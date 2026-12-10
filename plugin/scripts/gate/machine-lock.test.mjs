// #T31 machine-wide gate lock: real processes against a temp lock dir. Sequencing is proven with marker files the
// children write and wait on (the test decides when a child may finish), never with sleep races.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquire, describeSlots, pidAlive, slotCount } from "./machine-lock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCK = join(HERE, "machine-lock.mjs");
const root = mkdtempSync(join(tmpdir(), "machine-lock-"));
let seq = 0;
const fresh = () => { const d = join(root, `t${seq++}`); mkdirSync(d, { recursive: true }); return { dir: d, home: join(d, "locks") }; };
const baseEnv = (home, extra = {}) => ({ ...process.env, MAPLE_GATE_LOCK_DIR: home, MAPLE_GATE_LOCK_POLL_MS: "50", MAPLE_GATE_LOCK_WAIT_SECONDS: "90", ...extra });
delete process.env.MAPLE_GATE_LOCK_HELD; // a gate running this suite must not turn the cases below into "nested"

// A child that writes <dir>/<name>.started, waits for <dir>/<name>.go, writes <dir>/<name>.ended.
const GATED = join(root, "gated.mjs");
writeFileSync(GATED, `import{existsSync as e,writeFileSync as w}from"node:fs";const[,,d,n]=process.argv;
w(d+"/"+n+".pid",String(process.pid));w(d+"/"+n+".started","1");
await new Promise(r=>{const t=setInterval(()=>{if(e(d+"/"+n+".go")){clearInterval(t);r()}},25)});w(d+"/"+n+".ended","1");`);

const waitFor = async (fn, what, ms = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`timed out waiting for ${what}`);
};

function wrapper(args, env, opts = {}) {
  const p = spawn(process.execPath, [LOCK, "run", ...args], { env, stdio: ["ignore", "pipe", "pipe"], ...opts });
  let out = "", err = "";
  p.stdout.on("data", (b) => { out += b; });
  p.stderr.on("data", (b) => { err += b; });
  const exited = new Promise((r) => p.on("close", (code, signal) => r(code ?? signal)));
  return { p, out: () => out, err: () => err, exited };
}
const gated = (f, home, name, extra) => wrapper(["--label", name, "--", process.execPath, GATED, f.dir, name], baseEnv(home, extra));
const has = (f, file) => existsSync(join(f.dir, file));
const go = (f, name) => writeFileSync(join(f.dir, `${name}.go`), "1");
const deadPid = () => spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim();
const plantHolder = (home, i, h) => {
  mkdirSync(join(home, `slot-${i}`), { recursive: true });
  writeFileSync(join(home, `slot-${i}`, "holder.json"), JSON.stringify({ repo: "/some/repo", label: "planted", startedAt: new Date().toISOString(), host: hostname(), ...h }));
};

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };

await t("1 slot: two wrappers run strictly one after the other", async () => {
  const f = fresh();
  const a = gated(f, f.home, "a");
  await waitFor(() => has(f, "a.started"), "a to start");
  const b = gated(f, f.home, "b");
  await waitFor(() => /waiting for a gate slot/.test(b.err()), "b to report that it waits");
  assert.ok(!has(f, "b.started"), "b must not start while a holds the only slot");
  assert.match(b.err(), /slot-0: held - repo .*, a, \d+ min/, "the progress line names the holder");
  go(f, "a");
  assert.equal(await a.exited, 0);
  await waitFor(() => has(f, "b.started"), "b to start after a");
  assert.ok(has(f, "a.ended"), "a finished before b started");
  go(f, "b");
  assert.equal(await b.exited, 0);
  assert.ok(!existsSync(join(f.home, "slot-0")), "slot released");
});

await t("2 slots: two wrappers overlap", async () => {
  const f = fresh();
  const a = gated(f, f.home, "a", { MAPLE_GATE_LOCK_SLOTS: "2" });
  const b = gated(f, f.home, "b", { MAPLE_GATE_LOCK_SLOTS: "2" });
  await waitFor(() => has(f, "a.started") && has(f, "b.started"), "both to run at once");
  assert.ok(!has(f, "a.ended") && !has(f, "b.ended"));
  go(f, "a"); go(f, "b");
  assert.deepEqual([await a.exited, await b.exited], [0, 0]);
});

await t("a dead-pid holder is stolen", async () => {
  const f = fresh();
  plantHolder(f.home, 0, { pid: Number(deadPid()), startedAt: "2020-01-01T00:00:00.000Z" });
  const r = wrapper(["--", process.execPath, "-e", "console.log('ran')"], baseEnv(f.home));
  assert.equal(await r.exited, 0);
  assert.match(r.out(), /ran/);
});

await t("a live holder is never stolen, however old; the wait cap exits non-zero and does not run the command", async () => {
  const f = fresh();
  plantHolder(f.home, 0, { pid: process.pid, startedAt: "2000-01-01T00:00:00.000Z" });
  const r = wrapper(["--", process.execPath, "-e", "console.log('SHOULD-NOT-RUN')"], baseEnv(f.home, { MAPLE_GATE_LOCK_WAIT_SECONDS: "1" }));
  assert.equal(await r.exited, 75);
  assert.doesNotMatch(r.out(), /SHOULD-NOT-RUN/);
  assert.match(r.err(), /no gate slot after .*NOT running unlocked/s);
  assert.equal(JSON.parse(readFileSync(join(f.home, "slot-0", "holder.json"), "utf8")).pid, process.pid, "holder untouched");
});

await t("a dead wrapper whose child still runs (childPid alive) keeps the slot", async () => {
  const f = fresh();
  plantHolder(f.home, 0, { pid: Number(deadPid()), childPid: process.pid });
  await assert.rejects(acquire({ env: baseEnv(f.home), waitSeconds: 1, pollMs: 50, log() {}, handleSignals: false }), /NOT running unlocked/);
});

await t("a slot without holder.json is left alone while young, stolen after the grace", async () => {
  const f = fresh();
  mkdirSync(join(f.home, "slot-0"), { recursive: true });
  const young = wrapper(["--", process.execPath, "-e", "0"], baseEnv(f.home, { MAPLE_GATE_LOCK_WAIT_SECONDS: "1" }));
  assert.equal(await young.exited, 75);
  const old = new Date(Date.now() - 120_000);
  utimesSync(join(f.home, "slot-0"), old, old);
  const aged = wrapper(["--", process.execPath, "-e", "0"], baseEnv(f.home));
  assert.equal(await aged.exited, 0);
});

await t("nested acquire under MAPLE_GATE_LOCK_HELD takes no second slot (no deadlock with 1 slot)", async () => {
  const f = fresh();
  const inner = `const r=require("node:child_process").spawnSync(process.execPath,[${JSON.stringify(LOCK)},"run","--",process.execPath,"-e","process.exit(7)"],{stdio:"inherit"});process.exit(r.status===7?0:50+(r.status||0))`;
  const r = wrapper(["--", process.execPath, "-e", inner], baseEnv(f.home, { MAPLE_GATE_LOCK_WAIT_SECONDS: "20" }));
  assert.equal(await r.exited, 0, "the nested wrapper ran the command and passed its exit code through; stderr: " + r.err());
  assert.doesNotMatch(r.err(), /waiting for a gate slot/);
  // in-process: nested is detected only while the named slot has a live holder
  const g = fresh();
  plantHolder(g.home, 0, { pid: process.pid });
  const nested = await acquire({ env: baseEnv(g.home, { MAPLE_GATE_LOCK_HELD: join(g.home, "slot-0") }), log() {} });
  assert.equal(nested.held, "nested");
  assert.ok(!existsSync(join(g.home, "slot-1")));
  const stale = baseEnv(g.home, { MAPLE_GATE_LOCK_HELD: join(g.home, "slot-9"), MAPLE_GATE_LOCK_SLOTS: "2" });
  const real = await acquire({ env: stale, log() {}, handleSignals: false });
  assert.equal(real.held, "slot", "a stale HELD variable (no live holder behind it) does not grant re-entry");
  real.release();
});

await t("exit code passes through; the slot is released when the child fails", async () => {
  const f = fresh();
  for (const code of [0, 1, 42]) {
    const r = wrapper(["--", process.execPath, "-e", `process.exit(${code})`], baseEnv(f.home));
    assert.equal(await r.exited, code);
    assert.ok(!existsSync(join(f.home, "slot-0")), `slot released after exit ${code}`);
  }
  // A bare `npm` is npm.cmd on Windows: the direct spawn fails (ENOENT) and the shell retry must be the one
  // that settles the run. The dead first child's `close` once won that race and the run "failed" with 127.
  const npm = wrapper(["--", "npm", "--version"], baseEnv(f.home));
  assert.equal(await npm.exited, 0, "a bare npm runs through the wrapper; stderr: " + npm.err());
  assert.match(npm.out(), /\d+\.\d+\.\d+/, "and its output comes through");
  assert.ok(!existsSync(join(f.home, "slot-0")), "slot released after the npm run");
  const missing = wrapper(["--", "definitely-not-a-command-xyz"], baseEnv(f.home));
  assert.notEqual(await missing.exited, 0);
  assert.ok(!existsSync(join(f.home, "slot-0")), "slot released when the command cannot start");
});

await t("a wrapper killed hard: its still-running child keeps the slot; once that is gone the slot is stolen", async () => {
  const f = fresh();
  const a = gated(f, f.home, "a");
  await waitFor(() => has(f, "a.pid"), "child pid");
  const kid = Number(readFileSync(join(f.dir, "a.pid"), "utf8"));
  await waitFor(() => JSON.parse(readFileSync(join(f.home, "slot-0", "holder.json"), "utf8")).childPid != null, "childPid recorded");
  a.p.kill("SIGKILL");
  await a.exited;
  try {
    if (pidAlive(kid)) {
      await assert.rejects(acquire({ env: baseEnv(f.home), waitSeconds: 1, pollMs: 50, log() {}, handleSignals: false }), /NOT running unlocked/);
    } else console.log("  note: this platform killed the child together with the wrapper; the orphan-keeps-the-slot rule was not exercised here");
  } finally {
    try { process.kill(kid); } catch { /* already gone */ }
  }
  await waitFor(() => !pidAlive(kid), "the orphan to die");
  const l = await acquire({ env: baseEnv(f.home), waitSeconds: 10, pollMs: 50, log() {}, handleSignals: false });
  assert.equal(l.held, "slot", "dead wrapper + dead child: the slot is stolen");
  l.release();
});

await t("SIGTERM to the wrapper stops the child and releases the slot (POSIX only)", async () => {
  if (process.platform === "win32") { console.log("  skipped on win32: SIGTERM cannot be caught there; the stale rule above is what frees the slot"); return; }
  const f = fresh();
  const a = gated(f, f.home, "a");
  await waitFor(() => has(f, "a.started"), "a to start");
  const kid = Number(readFileSync(join(f.dir, "a.pid"), "utf8"));
  a.p.kill("SIGTERM");
  await a.exited;
  await waitFor(() => !pidAlive(kid), "the child to be stopped");
  assert.ok(!existsSync(join(f.home, "slot-0")), "slot released");
});

await t("MAPLE_GATE_LOCK=off warns loudly and still runs the command, without touching the slots", async () => {
  const f = fresh();
  plantHolder(f.home, 0, { pid: process.pid });
  const r = wrapper(["--", process.execPath, "-e", "console.log('ran')"], baseEnv(f.home, { MAPLE_GATE_LOCK: "off", MAPLE_GATE_LOCK_WAIT_SECONDS: "1" }));
  assert.equal(await r.exited, 0);
  assert.match(r.out(), /ran/);
  assert.match(r.err(), /DISABLED \(MAPLE_GATE_LOCK=off\).*recorded debt/);
});

await t("slot count: env, then machine.json gateLockSlots, then 1; describeSlots names the holder", () => {
  assert.equal(slotCount({ MAPLE_GATE_LOCK_SLOTS: "3" }), 3);
  for (const bad of ["0", "-1", "x", "1.5"]) assert.equal(slotCount({ MAPLE_GATE_LOCK_SLOTS: bad, HOME: root }) >= 1, true);
  const home = join(root, "fakehome");
  mkdirSync(join(home, ".maple"), { recursive: true });
  writeFileSync(join(home, ".maple", "machine.json"), JSON.stringify({ gateLockSlots: 4 }));
  const probe = (env) => spawnSync(process.execPath, ["--input-type=module", "-e", `import{slotCount}from${JSON.stringify("file:///" + LOCK.replace(/\\/g, "/"))};console.log(slotCount())`], { env: { ...process.env, HOME: home, USERPROFILE: home, ...env }, encoding: "utf8" }).stdout.trim();
  assert.equal(probe({ MAPLE_GATE_LOCK_SLOTS: "" }), "4");
  assert.equal(probe({ MAPLE_GATE_LOCK_SLOTS: "2" }), "2");
  rmSync(join(home, ".maple", "machine.json"));
  assert.equal(probe({ MAPLE_GATE_LOCK_SLOTS: "" }), "1");
  const f = fresh();
  plantHolder(f.home, 0, { pid: process.pid, repo: "/r/x", label: "lbl" });
  assert.match(describeSlots(f.home, 2).join("\n"), /slot-0: held - repo \/r\/x, lbl, \d+ min[\s\S]*slot-1: free/);
});

rmSync(root, { recursive: true, force: true });
console.log(`machine-lock: ${n} tests passed`);
