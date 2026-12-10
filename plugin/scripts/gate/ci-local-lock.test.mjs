// #T31: how scripts/ci-local.sh takes the machine-wide gate lock, against a throwaway git repo that holds copies of the real
// ci-local.sh and prepush-lib.sh (the real plugin dir supplies machine-lock.mjs). Nothing heavy runs: the cases stop at the
// stamp check, at the lock wait, or at a spy rule test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findBash, toPosix } from "./find-bash.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
if (!existsSync(join(REPO, "scripts", "ci-local.sh"))) { console.log("(skipped - no scripts/ci-local.sh in this checkout)"); process.exit(0); }
const bash = findBash();
const base = mkdtempSync(join(tmpdir(), "ci-local-lock-"));
const sb = join(base, "repo");
const locks = join(base, "locks");
const git = (...a) => { const r = spawnSync("git", a, { cwd: sb, encoding: "utf8" }); assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };

mkdirSync(join(sb, "scripts", "rules"), { recursive: true });
mkdirSync(join(sb, "plugin", "scripts", "prepush"), { recursive: true });
cpSync(join(REPO, "scripts", "ci-local.sh"), join(sb, "scripts", "ci-local.sh"));
cpSync(join(REPO, "plugin", "scripts", "prepush", "prepush-lib.sh"), join(sb, "plugin", "scripts", "prepush", "prepush-lib.sh"));
// the spy runs as the first gate step (project rules, step 1b): it records what the INNER run was given, then fails the gate fast
writeFileSync(join(sb, "scripts", "rules", "registry.json"), "{}\n");
writeFileSync(join(sb, "scripts", "rules", "spy.test.mjs"), `import{writeFileSync as w,readFileSync as r}from"node:fs";
w(process.env.SPY_OUT,JSON.stringify({held:process.env.MAPLE_GATE_LOCK_HELD||null,stdin:process.stdin.isTTY?"":r(0,"utf8")}));process.exit(1);\n`);
git("init", "-q", "-b", "main");
for (const [k, v] of [["user.email", "t@t"], ["user.name", "t"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git("config", k, v);
writeFileSync(join(sb, "a.txt"), "a\n");
git("add", "-A"); git("commit", "-q", "-m", "base");
const baseSha = git("rev-parse", "HEAD");
git("update-ref", "refs/remotes/origin/main", baseSha);
writeFileSync(join(sb, "notes.md"), "doc change\n");
git("add", "-A"); git("commit", "-q", "-m", "doc only");
const docHead = git("rev-parse", "HEAD");
writeFileSync(join(sb, "x.ts"), "export const x = 1;\n"); // lintable, but OUTSIDE the pushed range used below
git("add", "-A"); git("commit", "-q", "-m", "code");
const tree = git("rev-parse", "HEAD^{tree}");
const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");

// this suite itself runs inside a gate, which exports PP_* (e.g. PP_FORCE_FULL) and CI_FULL: the sandbox must not inherit them
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PP_|CI_FULL$|CI_PREPUSH|MAPLE_GATE_SKIP$|SKIP_LIVE_GATE$)/.test(k)));
const env = (extra = {}) => ({ ...clean,CI: "1", CI_PREPUSH: "", MAPLE_PLUGIN_DIR: join(HERE, "..", ".."), MAPLE_GATE_LOCK_DIR: locks, MAPLE_GATE_LOCK_POLL_MS: "50", MAPLE_GATE_LOCK_WAIT_SECONDS: "90", MAPLE_GATE_LOCK_HELD: "", ...extra });
const gate = (e, input) => {
  const t0 = Date.now();
  const r = spawnSync(bash, [toPosix(join(sb, "scripts", "ci-local.sh")), "gate"], { cwd: sb, encoding: "utf8", env: e, input, timeout: 60000 });
  return { ...r, ms: Date.now() - t0 };
};
const plantLiveHolder = () => {
  mkdirSync(join(locks, "slot-0"), { recursive: true });
  writeFileSync(join(locks, "slot-0", "holder.json"), JSON.stringify({ pid: process.pid, repo: "/another/repo", label: "other gate", startedAt: new Date().toISOString(), host: hostname() }));
};
const clearLocks = () => rmSync(locks, { recursive: true, force: true });
const writeStamp = () => { mkdirSync(join(common, "ci-gate-pass"), { recursive: true }); writeFileSync(join(common, "ci-gate-pass", `gate-${tree}`), "at 2026-01-01T00:00:00Z\nmode full\n"); };

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };

t("an already-passed tree returns at once with the only slot held by a live holder", () => {
  clearLocks(); plantLiveHolder(); writeStamp();
  const r = gate(env());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /already passed the gate \(stamp\), nothing re-run/);
  assert.doesNotMatch(r.stderr, /waiting for a gate slot/);
  assert.ok(r.ms < 30000, `took ${r.ms} ms`);
  assert.equal(JSON.parse(readFileSync(join(locks, "slot-0", "holder.json"), "utf8")).label, "other gate", "the other holder is untouched");
});

t("a tree that has not passed waits for the slot, and the wait cap stops it without running the gate", () => {
  clearLocks(); plantLiveHolder(); rmSync(join(common, "ci-gate-pass"), { recursive: true, force: true });
  const r = gate(env({ MAPLE_GATE_LOCK_WAIT_SECONDS: "2" }));
  assert.equal(r.status, 75, "OUT:" + r.stdout + "ERR:" + r.stderr);
  assert.match(r.stderr, /waiting for a gate slot[\s\S]*repo \/another\/repo, other gate/);
  assert.match(r.stderr, /NOT running unlocked/);
  assert.doesNotMatch(r.stdout, /already passed/);
});

t("pre-push stdin: the pushed refs reach the inner run through the wrapper (same push range, lock held)", () => {
  clearLocks(); rmSync(join(common, "ci-gate-pass"), { recursive: true, force: true });
  const spy = join(base, "spy.json");
  rmSync(spy, { force: true });
  const line = `refs/heads/feature ${docHead} refs/heads/feature ${"0".repeat(40)}\n`;
  const r = gate(env({ CI_PREPUSH: "1", SPY_OUT: spy }), line);
  assert.equal(r.status, 1, "the spy fails the gate on purpose: " + r.stdout + r.stderr);
  // the pushed ref names the doc-only commit: only the ref gives that range (without it the range would include x.ts and lint would run)
  assert.match(r.stdout, /skipped lint \(no changed lintable files\)/);
  assert.doesNotMatch(r.stdout, /full tier/);
  const seen = JSON.parse(readFileSync(spy, "utf8"));
  assert.ok(seen.held && seen.held.startsWith(locks), "the inner run sees MAPLE_GATE_LOCK_HELD = a slot under the lock dir");
  assert.ok(!existsSync(join(locks, "slot-0")), "slot released afterwards");
});

rmSync(base, { recursive: true, force: true });
console.log(`\nall ${n} ci-local lock tests passed`);
