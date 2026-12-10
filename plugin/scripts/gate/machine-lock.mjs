#!/usr/bin/env node
/**
 * machine-lock.mjs - the MACHINE-WIDE gate lock (#T31, D066 family). The land queue and the per-repo gate locks are
 * per repo, so gates of different repos used to run at the same time and overload the machine. This lock caps the
 * gates running across ALL repos on the machine at N (default 1). Protocol (also in docs/quality.md):
 *
 *   home      <os.homedir()>/.maple/gate-lock/        (override: env MAPLE_GATE_LOCK_DIR)
 *   slots     slot-0 .. slot-(N-1), each taken with an atomic mkdir
 *   holder    <slot>/holder.json = { pid, childPid?, repo, label, startedAt, host }
 *   N         env MAPLE_GATE_LOCK_SLOTS, else <home>/.maple/machine.json key `gateLockSlots`, else 1
 *   stale     the holder's pid (and childPid, when the wrapper recorded one) is not alive, or the slot has no
 *             holder.json and is older than 30 s. A LIVE holder is never robbed, however old its slot.
 *   re-entry  a run that holds a slot exports MAPLE_GATE_LOCK_HELD=<slot path>; a nested acquire that sees it (and
 *             a live holder.json in that slot) takes no second slot, so land -> gate and pre-push -> gate never deadlock.
 *   waiting   poll, one progress line at the start and then about once a minute naming who holds what. No timeout
 *             unless env MAPLE_GATE_LOCK_WAIT_SECONDS is set; then the wait fails (exit 75), never proceeds unlocked.
 *   off       env MAPLE_GATE_LOCK=off runs unlocked with a loud warning. An emergency switch = recorded debt.
 *
 * CLI (the recommended way for any tool to take the lock):
 *   node machine-lock.mjs run [--label <text>] -- <command...>   acquire, run with stdio inherited, release (also on
 *                                                                signals), exit with the command's exit code
 *   node machine-lock.mjs status                                  print the slots and who holds them
 * A command named `bash` is resolved with find-bash.mjs on Windows (never WSL's System32\bash.exe).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const EXIT_WAIT_CAP = 75; // EX_TEMPFAIL: the wait cap ran out, the command was NOT run
const HALF_WRITTEN_GRACE_SEC = 30;
const STEAL_MUTEX_STALE_SEC = 15;

export const pidAlive = (pid) => {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const lockDir = (env = process.env) => env.MAPLE_GATE_LOCK_DIR || join(homedir(), ".maple", "gate-lock");

/** N slots: env MAPLE_GATE_LOCK_SLOTS, else ~/.maple/machine.json gateLockSlots, else 1 (anything below 1 or not a number is 1). */
export function slotCount(env = process.env) {
  const ok = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 ? n : null; };
  const fromEnv = ok(env.MAPLE_GATE_LOCK_SLOTS);
  if (fromEnv) return fromEnv;
  try {
    const fromFile = ok(JSON.parse(readFileSync(join(homedir(), ".maple", "machine.json"), "utf8")).gateLockSlots);
    if (fromFile) return fromFile;
  } catch { /* no machine.json */ }
  return 1;
}

const holderFile = (slotPath) => join(slotPath, "holder.json");

export function readHolder(slotPath) {
  try { return JSON.parse(readFileSync(holderFile(slotPath), "utf8")); } catch { return null; }
}

function writeHolder(slotPath, holder) {
  const tmp = `${holderFile(slotPath)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(holder, null, 2) + "\n");
  renameSync(tmp, holderFile(slotPath));
}

/** A holder is alive while its pid, or the child its wrapper started, is alive. Another host's holder cannot be judged: alive. */
export function holderAlive(h, alive = pidAlive) {
  if (!h) return false;
  if (h.host && h.host !== hostname()) return true;
  return alive(h.pid) || (h.childPid != null && alive(h.childPid));
}

function repoOf(cwd) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  const top = r.status === 0 ? String(r.stdout).trim() : "";
  return top || cwd;
}

function slotAgeSec(slotPath) {
  try { return (Date.now() - statSync(slotPath).mtimeMs) / 1000; } catch { return 0; }
}

/** Slot state: free | held (live holder) | stale (dead holder, or no holder.json past the grace) | starting (no holder.json yet). */
export function slotState(slotPath, alive = pidAlive) {
  if (!existsSync(slotPath)) return { state: "free" };
  const holder = readHolder(slotPath);
  if (holder) return holderAlive(holder, alive) ? { state: "held", holder } : { state: "stale", holder };
  return slotAgeSec(slotPath) > HALF_WRITTEN_GRACE_SEC ? { state: "stale", holder: null } : { state: "starting", holder: null };
}

/** Remove a stale slot. A short mutex serialises stealers, so one can never remove the fresh slot another just took. */
function steal(home, slotPath, alive) {
  const mutex = join(home, ".steal");
  try {
    mkdirSync(mutex);
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (slotAgeSec(mutex) > STEAL_MUTEX_STALE_SEC) rmSync(mutex, { recursive: true, force: true }); // a stealer died inside
    return false;
  }
  try {
    if (slotState(slotPath, alive).state !== "stale") return false; // re-judged under the mutex
    const gone = `${slotPath}.stale-${process.pid}-${Date.now()}`;
    renameSync(slotPath, gone);
    rmSync(gone, { recursive: true, force: true });
    return true;
  } catch { return false; } finally {
    rmSync(mutex, { recursive: true, force: true });
  }
}

/** One line per slot: who holds it. */
export function describeSlots(home, n, alive = pidAlive) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    const p = join(home, `slot-${i}`);
    const s = slotState(p, alive);
    if (s.state === "free") lines.push(`slot-${i}: free`);
    else if (!s.holder) lines.push(`slot-${i}: ${s.state} (no holder.json yet)`);
    else {
      const min = Math.max(0, Math.round((Date.now() - Date.parse(s.holder.startedAt)) / 60000));
      lines.push(`slot-${i}: ${s.state === "stale" ? "stale holder" : "held"} - repo ${s.holder.repo}, ${s.holder.label || "gate"}, ${min} min (pid ${s.holder.pid})`);
    }
  }
  return lines;
}

export class GateLockTimeout extends Error {
  constructor(msg) { super(msg); this.name = "GateLockTimeout"; this.code = "GATE_LOCK_TIMEOUT"; }
}

const exitReleasers = new Set();
let hooksInstalled = false;
function installProcessHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on("exit", () => { for (const r of exitReleasers) r(); });
  // A signal must release the slot, then leave with the conventional code. (Windows delivers only SIGINT/SIGBREAK/SIGHUP to a handler.)
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129], ["SIGBREAK", 131]]) {
    try { process.on(sig, () => { for (const r of exitReleasers) r(); process.exit(code); }); } catch { /* signal unsupported here */ }
  }
}

/**
 * Take a slot (waiting for one). Resolves { held, slot, release(), env } where held is "slot" | "nested" | "off";
 * `env` is what a child must inherit (MAPLE_GATE_LOCK_HELD). Rejects with GateLockTimeout after the wait cap.
 * opts: { label, env, cwd, waitSeconds, pollMs, progressMs, log, alive, handleSignals }
 */
export async function acquire(opts = {}) {
  const env = opts.env || process.env;
  const log = opts.log || ((m) => console.error(m));
  if (env.MAPLE_GATE_LOCK === "off") {
    log("machine-gate-lock: DISABLED (MAPLE_GATE_LOCK=off) - this gate runs without the machine-wide lock and may overload the machine. This is recorded debt, not a routine switch.");
    return { held: "off", slot: null, release() {}, env: {} };
  }
  const alive = opts.alive || pidAlive;
  const heldPath = env.MAPLE_GATE_LOCK_HELD;
  if (heldPath && holderAlive(readHolder(heldPath), alive)) return { held: "nested", slot: heldPath, release() {}, env: {} };

  const home = lockDir(env);
  const n = slotCount(env);
  const cwd = opts.cwd || process.cwd();
  const cap = Number(opts.waitSeconds ?? env.MAPLE_GATE_LOCK_WAIT_SECONDS ?? 0);
  const pollMs = opts.pollMs ?? Number(env.MAPLE_GATE_LOCK_POLL_MS || 3000);
  const progressMs = opts.progressMs ?? Number(env.MAPLE_GATE_LOCK_PROGRESS_MS || 60000);
  const label = opts.label || "gate";
  mkdirSync(home, { recursive: true });
  const t0 = Date.now();
  let lastProgress = 0;

  for (;;) {
    for (let i = 0; i < n; i++) {
      const slotPath = join(home, `slot-${i}`);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          mkdirSync(slotPath);
        } catch (e) {
          if (e.code !== "EEXIST") throw e;
          if (slotState(slotPath, alive).state === "stale" && steal(home, slotPath, alive)) continue; // retry the mkdir once
          break;
        }
        const holder = { pid: process.pid, repo: repoOf(cwd), label, startedAt: new Date().toISOString(), host: hostname() };
        writeHolder(slotPath, holder);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          exitReleasers.delete(release);
          const h = readHolder(slotPath);
          if (h && h.pid === process.pid) rmSync(slotPath, { recursive: true, force: true });
        };
        exitReleasers.add(release);
        if (opts.handleSignals !== false) installProcessHooks();
        if (Date.now() - t0 > progressMs) log(`machine-gate-lock: got slot-${i} after ${Math.round((Date.now() - t0) / 1000)}s`);
        return {
          held: "slot", slot: slotPath, release, env: { MAPLE_GATE_LOCK_HELD: slotPath },
          setChild(childPid) { writeHolder(slotPath, { ...holder, childPid }); },
        };
      }
    }
    const waited = (Date.now() - t0) / 1000;
    if (cap > 0 && waited >= cap) {
      throw new GateLockTimeout(`machine-gate-lock: no gate slot after ${Math.round(waited)}s (MAPLE_GATE_LOCK_WAIT_SECONDS=${cap}); NOT running unlocked.\n  ${describeSlots(home, n, alive).join("\n  ")}`);
    }
    if (lastProgress === 0 || Date.now() - lastProgress >= progressMs) {
      lastProgress = Date.now();
      log(`machine-gate-lock: waiting for a gate slot (${n} slot${n > 1 ? "s" : ""}, one gate at a time across all repos). ${describeSlots(home, n, alive).join("; ")}`);
    }
    await sleep(pollMs);
  }
}

// ---- CLI ----------------------------------------------------------------------------------------------------------

function killTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else try { child.kill("SIGTERM"); } catch { /* gone */ }
}

async function resolveCommand(cmd) {
  if (cmd[0] !== "bash" || process.platform !== "win32") return cmd;
  const { findBash } = await import("./find-bash.mjs");
  return [findBash(), ...cmd.slice(1)];
}

const winQuote = (a) => (/^[\w.:\\/=@%+,-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

function startChild(cmd, env) {
  const run = (shell) => (shell
    ? spawn(cmd.map(winQuote).join(" "), { stdio: "inherit", env, shell: true })
    : spawn(cmd[0], cmd.slice(1), { stdio: "inherit", env }));
  const h = { child: run(false), done: null };
  h.done = new Promise((resolve) => {
    const wire = (c, retry) => {
      c.once("error", (e) => {
        if (retry && e.code === "ENOENT" && process.platform === "win32") {
          // pnpm.cmd, npm.cmd and friends. The dead child still emits `close` (a negative code) after `error`;
          // drop that listener so only the shell retry settles the run.
          c.removeAllListeners("close");
          h.child = run(true);
          if (h.onChild) h.onChild(h.child);
          wire(h.child, false);
          return;
        }
        console.error(`machine-gate-lock: cannot start ${cmd[0]}: ${e.message}`);
        resolve(127);
      });
      c.once("close", (code, signal) => resolve(code ?? (signal ? 128 + ({ SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1 }[signal] || 1) : 1)));
    };
    wire(h.child, true);
  });
  return h;
}

/** Run `cmd` under a slot. Returns the exit code to pass through. */
export async function runLocked(cmd, { label, env = process.env, cwd = process.cwd(), ...rest } = {}) {
  let lock;
  try {
    lock = await acquire({ label, env, cwd, ...rest });
  } catch (e) {
    if (e instanceof GateLockTimeout) { console.error(e.message); return EXIT_WAIT_CAP; }
    throw e;
  }
  try {
    const argv = await resolveCommand(cmd);
    const childEnv = { ...env, ...lock.env };
    const h = startChild(argv, childEnv);
    // record the child pid so a killed wrapper cannot free a still-running gate
    if (h.child.pid && lock.setChild) lock.setChild(h.child.pid);
    h.onChild = (c) => { if (c.pid && lock.setChild) lock.setChild(c.pid); }; // the shell retry is the real child
    const onSignal = () => killTree(h.child);
    const sigs = ["SIGTERM", "SIGHUP", "SIGBREAK"].filter((s) => { try { process.on(s, onSignal); return true; } catch { return false; } });
    const code = await h.done;
    for (const s of sigs) process.off(s, onSignal);
    return code;
  } finally {
    lock.release();
  }
}

function parseRun(argv) {
  const sep = argv.indexOf("--");
  const head = sep < 0 ? argv : argv.slice(0, sep);
  const cmd = sep < 0 ? [] : argv.slice(sep + 1);
  let label;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === "--label") label = head[++i];
    else return { error: `unknown argument: ${head[i]}` };
  }
  return { label, cmd };
}

export async function main(argv) {
  const [sub, ...rest] = argv;
  if (sub === "status") {
    const home = lockDir();
    const n = slotCount();
    console.log(`${home} (${n} slot${n > 1 ? "s" : ""})`);
    for (const l of describeSlots(home, n)) console.log(l);
    return 0;
  }
  if (sub === "run") {
    const p = parseRun(rest);
    if (p.error || p.cmd.length === 0) {
      console.error(`machine-gate-lock: ${p.error || "no command"}\nusage: node machine-lock.mjs run [--label <text>] -- <command...>`);
      return 2;
    }
    return runLocked(p.cmd, { label: p.label });
  }
  console.error("usage: node machine-lock.mjs run [--label <text>] -- <command...> | status");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
}
