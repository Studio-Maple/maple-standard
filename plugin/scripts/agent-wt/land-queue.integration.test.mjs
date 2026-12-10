// D066 landing queue, end to end with real git: temp origin + clone, real agent worktrees, the real maple-land.sh run as
// concurrent processes, a scripted gate. Proves: FIFO batch order with ONE gate, a conflicting branch returned while the
// rest land, a red gate bisected to the breaking branch (the rest land), a lock held by a live pid never stolen, a dead
// owner's lock reclaimed, dead landers' entries dropped, --no-push never pushes.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAND = join(HERE, "maple-land.sh").replace(/\\/g, "/");
const posix = (p) => p.replace(/\\/g, "/");
const base = realpathSync(mkdtempSync(join(tmpdir(), "maple-queue-")));
const origin = join(base, "origin.git");
const repo = join(base, "repo");
const gateLog = join(base, "gate.log");
const gateScript = join(base, "gate.sh");
const glock = join(base, "gate-lock"); // MAPLE_GATE_LOCK_DIR: tests never touch the real machine-wide lock
const lockRec = join(base, "lock.rec");
const advanceSh = join(base, "advance.sh"); // when present the gate runs it once: simulates a concurrent push to origin between gate and push

const run = (cwd, cmd, args, env = {}) => spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
const g = (cwd, ...args) => { const r = run(cwd, "git", args); assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };

// the gate: records the tip it ran on; red while bad.txt exists in the tree
writeFileSync(gateScript, `#!/usr/bin/env bash\ngit rev-parse HEAD >> "${posix(gateLog)}"\nif [ -n "$MAPLE_GATE_LOCK_HELD" ]; then { echo "HELD=$MAPLE_GATE_LOCK_HELD"; cat "$(cygpath -u "$MAPLE_GATE_LOCK_HELD" 2>/dev/null || echo "$MAPLE_GATE_LOCK_HELD")/holder.json"; } > "${posix(lockRec)}"; fi\nif [ -f "${posix(advanceSh)}" ]; then bash "${posix(advanceSh)}"; rm -f "${posix(advanceSh)}"; fi\nif [ -f bad.txt ]; then for i in $(seq 1 100); do echo "noise line $i"; done; echo "gate cwd: $(pwd)" >&2; echo "gate: bad.txt present" >&2; exit 7; fi\nexit 0\n`);
run(base, "git", ["init", "-q", "--bare", "-b", "main", origin]);
run(base, "git", ["init", "-q", "-b", "main", repo]);
for (const [k, v] of [["user.email", "t@t"], ["user.name", "t"], ["commit.gpgsign", "false"]]) g(repo, "config", k, v);
writeFileSync(join(repo, "maple.config.json"), JSON.stringify({
  project: { name: "t", slug: "t" },
  repo: { devBranch: "main", prodBranch: "main" },
  ci: { prePushTier: "gate", tiers: { gate: `bash "${posix(gateScript)}"` } },
}, null, 2));
writeFileSync(join(repo, "shared.txt"), "line1\nline2\nline3\n");
writeFileSync(join(repo, ".gitignore"), ".worktrees/\n");
g(repo, "add", "-A"); g(repo, "commit", "-q", "-m", "init");
g(repo, "remote", "add", "origin", origin); g(repo, "push", "-q", "origin", "main");
const common = realpathSync(join(repo, ".git"));
const lockDir = join(common, "maple-land.lock");
const queueDir = () => join(common, "maple", "land-queue", "origin--main");

const ENV = { MAPLE_LAND_POLL: "1", MAPLE_LAND_WAIT: "120", GIT_TERMINAL_PROMPT: "0", MAPLE_GATE_LOCK_DIR: glock, MAPLE_GATE_LOCK_HELD: "", MAPLE_GATE_LOCK: "", MAPLE_GATE_LOCK_POLL_MS: "100" };
let seq = 0;
/** worktree + one commit on a new agent branch */
function branch(slug, files) {
  const dir = join(repo, ".worktrees", slug);
  g(repo, "worktree", "add", "-q", "-b", `agent/${slug}`, dir, "origin/main");
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", `${slug}: ${Object.keys(files).join(",")}`);
  return dir;
}
const ACTIVE = [];
/** start maple-land.sh in a worktree; resolves with {code, out} */
function land(dir, extraArgs = [], env = {}) {
  const p = spawn("bash", [LAND, ...extraArgs], { cwd: dir, env: { ...process.env, ...ENV, ...env } });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  const done = new Promise((res) => p.on("close", (code) => res({ code, out })));
  const handle = { done, p, get out() { return out; } };
  ACTIVE.push(handle);
  return handle;
}
const until = async (fn, ms = 240000, what = "condition") => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return; await new Promise((r) => setTimeout(r, 200)); } for (const [i, a] of ACTIVE.entries()) console.error(`--- lander #${i} output ---
${a.out}`); throw new Error("timed out waiting for " + what); };
const entries = () => (existsSync(join(queueDir(), "entries")) ? readdirSync(join(queueDir(), "entries")).filter((f) => !f.startsWith(".")) : []);
const gateRuns = () => (existsSync(gateLog) ? readFileSync(gateLog, "utf8").split("\n").filter(Boolean).length : 0);
const originLog = () => g(repo, "log", "--format=%s", "origin/main").split("\n").filter(Boolean);
const refreshOrigin = () => g(repo, "fetch", "-q", "origin");

/** a live bash pid (MSYS pids are what kill -0 in the scripts can see) */
function liveHolder() {
  const p = spawn("bash", ["-c", "echo $$; while :; do sleep 1; done"], { stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((res) => p.stdout.once("data", (d) => res({ pid: String(d).trim(), kill: () => { try { p.kill(); } catch { /* gone */ } spawnSync("bash", ["-c", `kill ${String(d).trim()} 2>/dev/null`]); } })));
}
const writeLock = (pid, epoch = Math.floor(Date.now() / 1000)) => { mkdirSync(lockDir, { recursive: true }); writeFileSync(join(lockDir, "meta"), `${pid}\n${epoch}\nholder\n`); };
const resetGate = () => rmSync(gateLog, { force: true });
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };

await t("a batch lands in FIFO order with ONE gate on the combined tip", async () => {
  resetGate();
  const holder = await liveHolder();
  writeLock(holder.pid); // someone else owns the lock while A, B, C queue up
  const dirs = { a: branch("a", { "a.txt": "a" }), b: branch("b", { "b.txt": "b" }), c: branch("c", { "c.txt": "c" }) };
  const runs = {};
  for (const slug of ["a", "b", "c"]) {
    runs[slug] = land(dirs[slug]);
    await until(() => entries().some((e) => e.endsWith("-" + slug)), 240000, `entry ${slug}`);
  }
  holder.kill(); // owner dies -> its lock is stale (dead pid) -> one lander reclaims it and lands all three
  const res = await Promise.all(["a", "b", "c"].map((s) => runs[s].done));
  res.forEach((r, i) => assert.equal(r.code, 0, `lander ${"abc"[i]} failed:\n${r.out}`));
  refreshOrigin();
  assert.deepEqual(originLog().slice(0, 3), ["c: c.txt", "b: b.txt", "a: a.txt"], "FIFO order on the target");
  if (gateRuns() !== 1) for (const r of res) console.error("--- lander ---" + String.fromCharCode(10) + r.out);
  assert.equal(gateRuns(), 1, "one gate for the whole batch");
  assert.ok(existsSync(join(repo, ".worktrees", "a")) === false && existsSync(join(repo, ".worktrees", "c")) === false, "landed worktrees pruned");
  assert.equal(existsSync(join(repo, ".worktrees", "_land")), false, "integration worktree removed");
  assert.equal(existsSync(lockDir), false, "owner lock released");
  assert.equal(entries().length, 0, "queue empty");
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("a conflicting branch is returned to its owner while the others land (still one gate)", async () => {
  resetGate();
  const holder = await liveHolder(); writeLock(holder.pid);
  const dirs = {
    x: branch("x", { "shared.txt": "line1\nX WAS HERE\nline3\n" }),
    y: branch("y", { "shared.txt": "line1\nY WAS HERE\nline3\n" }),
    z: branch("z", { "z.txt": "z" }),
  };
  const runs = {};
  for (const slug of ["x", "y", "z"]) { runs[slug] = land(dirs[slug]); await until(() => entries().some((e) => e.endsWith("-" + slug)), 240000, `entry ${slug}`); }
  holder.kill();
  const [rx, ry, rz] = await Promise.all(["x", "y", "z"].map((s) => runs[s].done));
  assert.equal(rx.code, 0, rx.out); assert.equal(rz.code, 0, rz.out);
  assert.notEqual(ry.code, 0, "y must be returned");
  assert.match(ry.out, /NOT landed - rebase onto .* failed: conflicts in: shared\.txt/);
  assert.ok(existsSync(join(repo, ".worktrees", "y")), "the returned branch keeps its worktree");
  refreshOrigin();
  const log = originLog();
  assert.ok(log.includes("x: shared.txt") && log.includes("z: z.txt") && !log.includes("y: shared.txt"));
  assert.equal(gateRuns(), 1);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
  spawnSync("git", ["worktree", "remove", "--force", join(repo, ".worktrees", "y")], { cwd: repo });
  spawnSync("git", ["branch", "-D", "agent/y"], { cwd: repo });
});

await t("a red gate is bisected to the breaking branch: it is returned, the rest land", async () => {
  resetGate();
  const holder = await liveHolder(); writeLock(holder.pid);
  const dirs = { p: branch("p", { "p.txt": "p" }), q: branch("q", { "bad.txt": "bad" }), r: branch("r", { "r.txt": "r" }), s: branch("s", { "s.txt": "s" }) };
  const runs = {};
  for (const slug of ["p", "q", "r", "s"]) { runs[slug] = land(dirs[slug]); await until(() => entries().some((e) => e.endsWith("-" + slug)), 240000, `entry ${slug}`); }
  holder.kill();
  const res = Object.fromEntries(await Promise.all(["p", "q", "r", "s"].map(async (s) => [s, await runs[s].done])));
  for (const s of ["p", "r", "s"]) assert.equal(res[s].code, 0, `${s} should land:\n${res[s].out}`);
  assert.notEqual(res.q.code, 0);
  assert.match(res.q.out, /NOT landed - the gate went red when this branch joined the batch/);
  // the returned lander prints the owner's failure log: culprit, members, exit code, failing command, output tail
  const qlog = res.q.out.slice(res.q.out.indexOf("---- land gate failure log"));
  assert.match(qlog, /culprit: q\n/);
  assert.match(qlog, /batch members: p q r s\n/);
  assert.match(qlog, /exit code: 7\n/);
  assert.match(qlog, /failing command: bash .*gate\.sh/);
  assert.match(qlog, /bisected over 4 branches in 2 probe\(s\)/);
  assert.match(qlog, /gate: bad\.txt present/);
  for (const s of ["p", "r", "s"]) assert.doesNotMatch(res[s].out, /land gate failure log/, `${s} landed: no failure log`);
  assert.equal(readdirSync(join(queueDir(), "results")).length, 0, "no results or logs left behind");
  refreshOrigin();
  const log = originLog();
  assert.ok(log.includes("p: p.txt") && log.includes("r: r.txt") && log.includes("s: s.txt") && !log.some((l) => l.startsWith("q:")));
  // 1 red on the full batch + 2 bisect probes (first 2, first 1) + 1 green re-batch of the rest = 4
  assert.equal(gateRuns(), 4, "gate runs: " + readFileSync(gateLog, "utf8"));
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
  spawnSync("git", ["worktree", "remove", "--force", join(repo, ".worktrees", "q")], { cwd: repo });
  spawnSync("git", ["branch", "-D", "agent/q"], { cwd: repo });
});

await t("a lock held by a LIVE pid is never stolen, however old: the lander gives up, the lock stays", async () => {
  const holder = await liveHolder();
  writeLock(holder.pid, Math.floor(Date.now() / 1000) - 5 * 3600);
  spawnSync("touch", ["-d", "5 hours ago", lockDir]);
  const dir = branch("w", { "w.txt": "w" });
  const r = await land(dir, [], { MAPLE_LAND_WAIT: "5" }).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /gave up after \d+s waiting in the land queue/);
  assert.equal(readFileSync(join(lockDir, "meta"), "utf8").split("\n")[0], holder.pid, "the live holder's lock is untouched");
  assert.equal(entries().length, 0, "the giver-up removed its own queue entry");
  holder.kill();
  rmSync(lockDir, { recursive: true, force: true });
  // now free: the same branch lands normally
  const ok = await land(dir).done;
  assert.equal(ok.code, 0, ok.out);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("an entry whose lander is dead is dropped, not landed", async () => {
  resetGate();
  mkdirSync(join(queueDir(), "entries"), { recursive: true });
  writeFileSync(join(queueDir(), "entries", "1-999999-ghost"), "slug=ghost\nbranch=agent/ghost\nwt=/nowhere\npid=999999\nat=0\n");
  const dir = branch("v", { "v.txt": "v" });
  const r = await land(dir).done;
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /dropping queue entry '1-999999-ghost'/);
  assert.equal(entries().length, 0);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("--no-push rebases and gates this branch alone and pushes nothing", async () => {
  resetGate();
  refreshOrigin();
  const before = g(repo, "rev-parse", "origin/main");
  const dir = branch("np", { "np.txt": "np" });
  const r = await land(dir, ["--no-push"]).done;
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /--no-push: rebased \+ gated but NOT pushed/);
  refreshOrigin();
  assert.equal(g(repo, "rev-parse", "origin/main"), before);
  assert.ok(existsSync(dir), "worktree left in place");
  assert.equal(gateRuns(), 1);
});

await t("a single member whose gate fails gets the log printed: command, exit code, 80-line tail, no local paths", async () => {
  resetGate();
  const dir = branch("solo", { "bad.txt": "bad" });
  const r = await land(dir).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /NOT landed - gate \(gate\) failed on this branch/);
  assert.ok(r.out.includes("---- land gate failure log"), "log printed:\n" + r.out);
  const lg = r.out.slice(r.out.indexOf("---- land gate failure log"));
  assert.match(lg, /culprit: solo\n/);
  assert.match(lg, /batch members: solo\n/);
  assert.match(lg, /exit code: 7\n/);
  assert.match(lg, /--- last 80 of 102 gate output lines ---/);
  assert.match(lg, /noise line 100\n/);
  assert.doesNotMatch(lg, /noise line 1\n/, "truncated to the tail");
  assert.doesNotMatch(lg, /noise line 21\n/, "truncated to the tail");
  assert.match(lg, /noise line 23\n/, "line 23 is the first of the last 80");
  assert.equal(lg.split("\n").filter((l) => /^noise line /.test(l)).length, 78, "78 noise lines + cwd + message = 80");
  assert.match(lg, /gate cwd: <repo>\/\.worktrees\/_land/, "owner paths scrubbed");
  assert.equal(lg.includes(posix(repo)), false, "the owner repo path is scrubbed from the log");
  assert.equal(readdirSync(join(queueDir(), "results")).length, 0, "log removed with the verdict");
  spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: repo });
  spawnSync("git", ["branch", "-D", "agent/solo"], { cwd: repo });
});

await t("a green gate writes no failure log", async () => {
  resetGate();
  const r = await land(branch("fine", { "fine.txt": "f" })).done;
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /land gate failure log/);
  assert.equal(readdirSync(join(queueDir(), "results")).length, 0);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

// ---- machine-wide gate lock: the project's own gate command runs under it (lock dir is a temp dir) ----------------
const slot0 = join(glock, "slot-0");
const readRec = () => { const t = readFileSync(lockRec, "utf8"); return { held: t.match(/^HELD=(.*)$/m)[1].trim(), holder: JSON.parse(t.slice(t.indexOf("{"))) }; };
const plantHolder = () => { mkdirSync(slot0, { recursive: true }); writeFileSync(join(slot0, "holder.json"), JSON.stringify({ pid: process.pid, repo: "/another/repo", label: "other gate", startedAt: new Date().toISOString(), host: hostname() })); };
const dropWt = (slug) => { spawnSync("git", ["worktree", "remove", "--force", join(repo, ".worktrees", slug)], { cwd: repo }); spawnSync("git", ["branch", "-D", `agent/${slug}`], { cwd: repo }); };

await t("--no-push: the gate holds a machine-wide slot (label land <slug>) while it runs, frees it after (green)", async () => {
  resetGate(); rmSync(lockRec, { force: true }); rmSync(glock, { recursive: true, force: true });
  const r = await land(branch("lg1", { "lg1.txt": "1" }), ["--no-push"]).done;
  assert.equal(r.code, 0, r.out);
  const rec = readRec();
  assert.equal(posix(rec.held), posix(slot0), "the gate saw MAPLE_GATE_LOCK_HELD = the slot");
  assert.equal(rec.holder.label, "land lg1");
  assert.equal(existsSync(slot0), false, "slot freed after a green gate");
  dropWt("lg1");
});

await t("--no-push: a red gate frees the slot too, and the gate's failure still fails the land", async () => {
  resetGate(); rmSync(lockRec, { force: true });
  const r = await land(branch("lg2", { "bad.txt": "x" }), ["--no-push"]).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /gate \(gate\) FAILED/);
  assert.match(r.out, /gate: bad\.txt present/, "gate output reaches the lander");
  assert.equal(readRec().holder.label, "land lg2");
  assert.equal(existsSync(slot0), false, "slot freed after a red gate");
  dropWt("lg2");
});

await t("queue path: the batch gate holds a slot (label land batch of 1), frees it after; exit/output handling unchanged", async () => {
  resetGate(); rmSync(lockRec, { force: true });
  const ok = await land(branch("lg3", { "lg3.txt": "3" })).done;
  assert.equal(ok.code, 0, ok.out);
  assert.equal(readRec().holder.label, "land batch of 1");
  assert.equal(posix(readRec().held), posix(slot0));
  assert.equal(existsSync(slot0), false, "slot freed after a green batch gate");
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
  rmSync(lockRec, { force: true });
  const bad = await land(branch("lg4", { "bad.txt": "x" })).done;
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /NOT landed - gate \(gate\) failed on this branch/);
  const lg = bad.out.slice(bad.out.indexOf("---- land gate failure log"));
  assert.match(lg, /exit code: 7\n/, "the gate's own exit code survives the wrapper");
  assert.match(lg, /noise line 100\n/, "gate output still captured through tee");
  assert.equal(existsSync(slot0), false, "slot freed after a red batch gate");
  dropWt("lg4");
});

await t("--no-push with the only slot held by a live holder: the land fails with the lock's message and the gate does NOT run", async () => {
  resetGate(); rmSync(lockRec, { force: true }); rmSync(glock, { recursive: true, force: true });
  plantHolder();
  const r = await land(branch("lg5", { "lg5.txt": "5" }), ["--no-push"], { MAPLE_GATE_LOCK_WAIT_SECONDS: "2" }).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /no gate slot after \d+s[\s\S]*NOT running unlocked/);
  assert.match(r.out, /repo \/another\/repo, other gate/, "names the holder");
  assert.equal(gateRuns(), 0, "the gate never ran");
  assert.equal(existsSync(lockRec), false);
  assert.ok(existsSync(join(slot0, "holder.json")), "the live holder's slot is untouched");
  dropWt("lg5");
});

await t("queue path with the only slot held: no gate run, no bisect blame, the branch is told to re-run", async () => {
  resetGate(); rmSync(lockRec, { force: true });
  plantHolder();
  const dir = branch("lg6", { "lg6.txt": "6" });
  const r = await land(dir, [], { MAPLE_GATE_LOCK_WAIT_SECONDS: "2" }).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /no machine-wide gate slot within MAPLE_GATE_LOCK_WAIT_SECONDS; the gate did NOT run/);
  assert.equal(gateRuns(), 0, "the gate never ran");
  assert.ok(existsSync(dir), "the worktree is kept");
  rmSync(glock, { recursive: true, force: true });
  const ok = await land(dir).done; // slot free again: the same branch lands
  assert.equal(ok.code, 0, ok.out);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("a nested run (MAPLE_GATE_LOCK_HELD = a live slot) takes no second slot and does not deadlock", async () => {
  resetGate(); rmSync(lockRec, { force: true }); rmSync(glock, { recursive: true, force: true });
  plantHolder();
  const r = await land(branch("lg7", { "lg7.txt": "7" }), ["--no-push"], { MAPLE_GATE_LOCK_HELD: slot0, MAPLE_GATE_LOCK_WAIT_SECONDS: "2" }).done;
  assert.equal(r.code, 0, r.out);
  assert.equal(readRec().holder.label, "other gate", "the gate ran under the existing holder, no second slot");
  rmSync(glock, { recursive: true, force: true });
  dropWt("lg7");
});

// ---- push failure classification (T36): only a confirmed non-fast-forward retries ------------------------------------
const hookFile = join(common, "hooks", "pre-push");
const preReceive = join(origin, "hooks", "pre-receive");

await t("a pre-push hook that declines the push: ONE gate, no retry, names the hook, shows its output, branch unlanded and re-landable", async () => {
  resetGate(); refreshOrigin();
  const before = g(repo, "rev-parse", "origin/main");
  mkdirSync(join(common, "hooks"), { recursive: true });
  writeFileSync(hookFile, "#!/bin/sh\necho 'FIXTURE-HOOK-OUTPUT: lint is red' >&2\nexit 1\n", { mode: 0o755 });
  const dir = branch("hk", { "hk.txt": "hk" });
  const r = await land(dir).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /push declined by the pre-push hook \(main did not move\)/);
  assert.match(r.out, /FIXTURE-HOOK-OUTPUT: lint is red/, "hook output shown");
  assert.match(r.out, /---- land push failure log/);
  assert.doesNotMatch(r.out, /retrying the batch|keeps moving|non-ff/);
  assert.equal(gateRuns(), 1, "no re-gate");
  refreshOrigin();
  assert.equal(g(repo, "rev-parse", "origin/main"), before, "target untouched");
  assert.ok(existsSync(dir), "worktree kept");
  assert.equal(existsSync(join(repo, ".worktrees", "_land")), false, "integration worktree removed");
  assert.equal(existsSync(lockDir), false, "owner lock released");
  assert.equal(entries().length, 0, "queue empty");
  assert.equal(readdirSync(join(queueDir(), "results")).length, 0, "no results or logs left behind");
  rmSync(hookFile, { force: true });
  const ok = await land(dir).done;
  assert.equal(ok.code, 0, ok.out);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("a real non-fast-forward (origin advanced between gate and push) still retries the batch and lands", async () => {
  resetGate();
  const other = join(base, "other-clone");
  rmSync(other, { recursive: true, force: true });
  run(base, "git", ["clone", "-q", origin, other]);
  for (const [k, v] of [["user.email", "t@t"], ["user.name", "t"], ["commit.gpgsign", "false"]]) g(other, "config", k, v);
  writeFileSync(advanceSh, `#!/usr/bin/env bash\ncd "${posix(other)}" && git pull -q --ff-only origin main && echo x > concurrent.txt && git add -A && git commit -q -m "concurrent: concurrent.txt" && git push -q origin main\n`);
  const r = await land(branch("nf", { "nf.txt": "nf" })).done;
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rejected \(non-ff: main moved\) - retrying the batch/);
  assert.equal(gateRuns(), 2, "gate ran again on the rebased tip");
  refreshOrigin();
  const log = originLog();
  assert.ok(log.includes("nf: nf.txt") && log.includes("concurrent: concurrent.txt"));
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

await t("a remote rejection (pre-receive hook): stops at once, quotes the remote's reason, branch unlanded and re-landable", async () => {
  resetGate(); refreshOrigin();
  const before = g(repo, "rev-parse", "origin/main");
  mkdirSync(join(origin, "hooks"), { recursive: true });
  writeFileSync(preReceive, "#!/bin/sh\necho 'FIXTURE-REMOTE-REASON: branch is protected' >&2\nexit 1\n", { mode: 0o755 });
  const dir = branch("rr", { "rr.txt": "rr" });
  const r = await land(dir).done;
  assert.notEqual(r.code, 0);
  assert.match(r.out, /the remote refused the push \(FIXTURE-REMOTE-REASON: branch is protected\)/);
  assert.doesNotMatch(r.out, /retrying the batch|keeps moving|pre-push hook/);
  assert.equal(gateRuns(), 1, "no re-gate");
  refreshOrigin();
  assert.equal(g(repo, "rev-parse", "origin/main"), before);
  assert.ok(existsSync(dir), "worktree kept");
  assert.equal(existsSync(join(repo, ".worktrees", "_land")), false, "integration worktree removed");
  assert.equal(existsSync(lockDir), false, "owner lock released");
  assert.equal(readdirSync(join(queueDir(), "results")).length, 0);
  rmSync(preReceive, { force: true });
  const ok = await land(dir).done;
  assert.equal(ok.code, 0, ok.out);
  g(repo, "pull", "-q", "--ff-only", "origin", "main");
});

try { run(repo, "git", ["worktree", "prune"]); } catch { /* best effort */ }
console.log(`\nall ${n} land-queue tests passed`);
