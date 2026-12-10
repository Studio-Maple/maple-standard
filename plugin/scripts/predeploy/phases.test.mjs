// Blockers first (#T32): the cheap blocking scanners run before anything long, a blocking finding there stops a stamping run,
// `run.mjs blockers` runs only that phase and never stamps, and the live quick checks stand alone. One throwaway git repo;
// every scanner is a fake (marker-writing commands, a fake gitleaks preset); no Docker, no network, no real scanner.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BLOCKER_PRESETS, phaseOf, splitPhases, runPhases } from "./phases.mjs";
import { PRESETS } from "./catalog.mjs";
import { configHash, normalize, validatePredeploy } from "./config.mjs";
import { headSha } from "./lib.mjs";
import { liveScans, reportPath, stampPath } from "./state.mjs";
import { judgeLive, livePreflight } from "./livescan.mjs";
import { recordGateRun } from "./claimed-green-ledger.mjs";
import { main as runGate } from "./run.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const base = mkdtempSync(join(tmpdir(), "predeploy-phases-"));
process.env.MAPLE_GATE_LOCK_DIR = join(base, "lock"); // never wait behind a real gate on this machine
const origin = join(base, "origin.git");
const repo = join(base, "repo");
const g = (args, cwd = repo) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, args.join(" ") + r.stderr); return r.stdout.trim(); };
spawnSync("git", ["init", "-q", "--bare", origin]);
spawnSync("git", ["init", "-q", repo]);
g(["config", "user.email", "t@t"]); g(["config", "user.name", "t"]); g(["config", "commit.gpgsign", "false"]);
g(["checkout", "-q", "-b", "main"]); g(["remote", "add", "origin", origin]);

const LEDGER = "# Decisions\n\n## D161 | 2026-10-01 | Test exception decision\nbody\n";
const OPT_OUT = { optOut: { bundle: { decision: "D161", why: "fixture repo: no web build to scan (the D072 opt-out path)" } } };
const ORDER = join(base, "order.txt").replace(/\\/g, "/");
// A command check that records that it started; `exit` makes it produce one blocking finding (exit-code parse).
const mark = (id, extra = {}, exit = 0) => ({ id, command: `node -e "require('fs').appendFileSync('${ORDER}', '${id},'); process.exit(${exit})"`, ...extra });
const started = () => (existsSync(ORDER) ? readFileSync(ORDER, "utf8").split(",").filter(Boolean) : []);
const reset = () => rmSync(ORDER, { force: true });
const cfgOf = (checks, extra = {}) => ({ project: { name: "t", slug: "t" }, predeploy: { checks, exposure: OPT_OUT, concurrency: 2, ...extra } });
const commit = (cfg, files = {}) => {
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify(cfg, null, 2));
  if (!files["predeploy-allowlist.json"]) rmSync(join(repo, "predeploy-allowlist.json"), { force: true });
  for (const [k, v] of Object.entries({ "docs/decisions.md": LEDGER, ...files })) { mkdirSync(dirname(join(repo, k)), { recursive: true }); writeFileSync(join(repo, k), v); }
  g(["add", "-A"]); g(["commit", "-q", "-m", "c", "--allow-empty"]);
  return cfg;
};
const quiet = async (fn) => {
  const lines = []; const log = console.log; const err = console.error;
  console.log = (...a) => lines.push(a.join(" ")); console.error = (...a) => lines.push(a.join(" "));
  try { return { code: await fn(), text: lines.join("\n") }; } finally { console.log = log; console.error = err; }
};
const OK_RESOLVE = (name) => ({ name, mode: "native", version: "fake", bin: name });
const SEAMS = { preflightSeams: { resolve: OK_RESOLVE, docker: () => ({ ok: true, detail: "fake" }), credExists: () => true } };
const FAKE_FINDING = { id: "generic-api-key", severity: "high", message: "secret in an old commit on another branch", location: "old.txt" };
const withFakeGitleaks = async (findings, fn) => {
  const prev = PRESETS.gitleaks;
  PRESETS.gitleaks = { ...prev, run: async () => { appendOrder("gitleaks"); return { findings }; } };
  try { return await fn(); } finally { PRESETS.gitleaks = prev; }
};
const appendOrder = (id) => writeFileSync(ORDER, (existsSync(ORDER) ? readFileSync(ORDER, "utf8") : "") + id + ",");

await t("classification: the static scans are blockers, everything else (incl. plain commands) is main; `phase` overrides", () => {
  assert.deepEqual([...BLOCKER_PRESETS].sort(), ["actionlint", "gitleaks", "hadolint", "shellcheck", "suppression-audit"]);
  assert.equal(phaseOf({ id: "a", preset: "gitleaks" }), "blockers");
  for (const p of ["semgrep", "osv-scanner", "npm-audit", "trivy-fs", "trivy-image", "checkov", "terraform", "snyk", "stack-exposure", "deps-freshness"]) assert.equal(phaseOf({ id: "x", preset: p }), "main", p);
  assert.equal(phaseOf({ id: "c", command: "true" }), "main");
  assert.equal(phaseOf({ id: "c", command: "true", phase: "blockers" }), "blockers");
  assert.equal(phaseOf({ id: "s", preset: "gitleaks", phase: "main" }), "main");
  const s = splitPhases([{ id: "l", preset: "semgrep" }, { id: "b", preset: "gitleaks" }, { id: "m", command: "x" }]);
  assert.deepEqual([s.blockers.map((c) => c.id), s.main.map((c) => c.id)], [["b"], ["l", "m"]]);
});

await t("config: `phase` validates, trivy-image/github cannot be blockers, and it never changes the stamp's config hash", () => {
  const ok = { project: {}, predeploy: { checks: [{ id: "a", command: "true", phase: "blockers" }] } };
  assert.deepEqual(validatePredeploy(ok), []);
  assert.match(validatePredeploy({ predeploy: { checks: [{ id: "a", command: "true", phase: "later" }] } }).join("\n"), /phase: blockers \| main/);
  assert.match(validatePredeploy({ predeploy: { checks: [{ id: "a", preset: "trivy-image", options: {}, phase: "blockers" }] } }).join("\n"), /cannot be a blockers-phase/);
  const plain = normalize({ predeploy: { checks: [{ id: "a", command: "true" }] } });
  const tagged = normalize({ predeploy: { checks: [{ id: "a", command: "true", phase: "blockers" }] } });
  assert.equal(configHash(plain), configHash(tagged));
});

await t("order: blockers run before long checks even when the config lists them last; a clean run runs EVERYTHING, stamps, and records the phases", async () => {
  reset();
  commit(cfgOf([mark("long-a"), mark("long-b"), mark("blk", { phase: "blockers" })]));
  const r = await quiet(() => runGate(["--root", repo], SEAMS));
  assert.equal(r.code, 0, r.text);
  const order = started();
  assert.equal(order[0], "blk", `blockers first, got ${order}`);
  assert.deepEqual([...order].sort(), ["blk", "long-a", "long-b"]);
  assert.match(r.text, /phase 1\/2 blockers: blk/); assert.match(r.text, /phase 2\/2 main: long-a, long-b/);
  assert.ok(r.text.indexOf("phase 1/2") < r.text.indexOf("phase 2/2"));
  const sha = headSha(repo);
  const rep = JSON.parse(readFileSync(reportPath(repo, sha), "utf8"));
  assert.deepEqual(rep.checks.map((c) => c.id), ["long-a", "long-b", "blk"], "report keeps config order");
  assert.deepEqual(rep.phases.map((p) => [p.name, p.checks]), [["blockers", ["blk"]], ["main", ["long-a", "long-b"]]]);
  assert.deepEqual(rep.timing.phases.map((p) => p.name), ["blockers", "main"]);
  assert.equal(rep.status, "pass"); assert.equal(rep.stoppedEarly, undefined);
  const stamp = JSON.parse(readFileSync(stampPath(repo, sha), "utf8"));
  assert.deepEqual(stamp.checks.map((c) => c.id), ["long-a", "long-b", "blk"], "the stamp attests every check, in config order");
});

await t("early stop: a blocking blockers-phase finding stops the run - long checks never start, report written, exit 1, NO stamp", async () => {
  reset();
  commit(cfgOf([mark("long-a"), mark("blk", { phase: "blockers" }, 1), mark("long-b")]));
  const r = await quiet(() => runGate(["--root", repo], SEAMS));
  assert.equal(r.code, 1, r.text);
  assert.deepEqual(started(), ["blk"], "only the blocker started");
  assert.match(r.text, /STOPPED after the blockers phase/); assert.match(r.text, /GATE STOPPED AT THE BLOCKERS PHASE: 2 long check\(s\) were not started \(long-a, long-b\)/);
  assert.match(r.text, /\[blk\]/); assert.match(r.text, /GATE FAILED/);
  const sha = headSha(repo);
  assert.ok(!existsSync(stampPath(repo, sha)), "no stamp");
  const rep = JSON.parse(readFileSync(reportPath(repo, sha), "utf8"));
  assert.equal(rep.status, "fail"); assert.equal(rep.stage, "blockers"); assert.equal(rep.stoppedEarly, true);
  assert.deepEqual(rep.notRun, ["long-a", "long-b"]); assert.deepEqual(rep.checks.map((c) => c.id), ["blk"]);
  assert.ok(rep.blocking.some((f) => f.check === "blk"));
});

await t("early stop with the secret-scan preset (classified by preset, no `phase` key): the git-history finding fails the run before the long scanner", async () => {
  reset();
  await withFakeGitleaks([FAKE_FINDING], async () => {
    commit(cfgOf([mark("long-a"), { id: "gitleaks", preset: "gitleaks" }]));
    const r = await quiet(() => runGate(["--root", repo], SEAMS));
    assert.equal(r.code, 1, r.text);
    assert.deepEqual(started(), ["gitleaks"]);
    assert.match(r.text, /\[gitleaks\] generic-api-key/);
    assert.ok(!existsSync(stampPath(repo, headSha(repo))));
  });
});

await t("an allowlisted blockers-phase finding does NOT stop the run (same filters as the final verdict), and the run still stamps", async () => {
  reset();
  const exp = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const al = JSON.stringify({ version: 1, entries: [{ check: "gitleaks", id: "generic-api-key", reason: "fixture exception, long enough", owner: "me", expires: exp }] });
  await withFakeGitleaks([FAKE_FINDING], async () => {
    commit(cfgOf([mark("long-a"), { id: "gitleaks", preset: "gitleaks" }]), { "predeploy-allowlist.json": al });
    const r = await quiet(() => runGate(["--root", repo], SEAMS));
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(started(), ["gitleaks", "long-a"]);
    assert.ok(existsSync(stampPath(repo, headSha(repo))));
    assert.match(r.text, /NOT ZERO/);
  });
});

await t("a run that cannot stamp (--check subset) runs every selected check in phase order, with no early stop", async () => {
  reset();
  commit(cfgOf([mark("long-a"), mark("blk", { phase: "blockers" }, 1)]));
  const r = await quiet(() => runGate(["--root", repo, "--check", "long-a", "--check", "blk"], SEAMS));
  assert.equal(r.code, 1, r.text);
  assert.deepEqual(started(), ["blk", "long-a"]);
  assert.ok(!existsSync(stampPath(repo, headSha(repo))));
});

await t("runPhases unit: stopOnBlock false never skips; `only` runs the blockers and lists the rest as not run", async () => {
  const pd = normalize(cfgOf([mark("long-a"), mark("blk", { phase: "blockers" }, 1)]));
  const ctx = { root: repo, outDir: base, scanRoot: repo, scanRootPosix: repo.replace(/\\/g, "/"), sha: "a".repeat(40) };
  reset();
  const judge = (rs) => rs.flatMap((r) => r.findings);
  const all = await runPhases(pd.checks, pd, ctx, { stopOnBlock: false, judge });
  assert.equal(all.stoppedAt, null); assert.deepEqual(all.results.map((r) => r.id), ["long-a", "blk"]);
  reset();
  const only = await runPhases(pd.checks, pd, ctx, { only: "blockers", judge });
  assert.deepEqual(only.results.map((r) => r.id), ["blk"]); assert.deepEqual(only.notRun, ["long-a"]);
  assert.deepEqual(started(), ["blk"]);
});

await t("`run.mjs blockers`: only the blockers phase, says it is not the gate, exit 1 on a finding / 0 clean, NEVER a stamp or a gate report", async () => {
  reset();
  commit(cfgOf([mark("long-a"), mark("blk", { phase: "blockers" })]));
  const sha = headSha(repo);
  const ok = await quiet(() => runGate(["blockers", "--root", repo], SEAMS));
  assert.equal(ok.code, 0, ok.text);
  assert.deepEqual(started(), ["blk"]);
  assert.match(ok.text, /NOT the gate: no stamp is issued/); assert.match(ok.text, /BLOCKERS CLEAN/); assert.match(ok.text, /not the gate and issued no stamp/);
  assert.ok(!existsSync(stampPath(repo, sha)) && !existsSync(reportPath(repo, sha)), "no stamp, no report");
  reset();
  commit(cfgOf([mark("long-a"), mark("blk", { phase: "blockers" }, 1)]));
  const bad = await quiet(() => runGate(["blockers", "--root", repo, "--json"], SEAMS));
  assert.equal(bad.code, 1, bad.text);
  assert.deepEqual(started(), ["blk"]);
  const json = JSON.parse(bad.text.slice(bad.text.indexOf("{"), bad.text.lastIndexOf("}") + 1));
  assert.equal(json.gate, false); assert.equal(json.stamp, false); assert.equal(json.ok, false); assert.deepEqual(json.notRun, ["long-a"]);
  const sha2 = headSha(repo);
  assert.ok(!existsSync(stampPath(repo, sha2)) && !existsSync(reportPath(repo, sha2)));
});

await t("`blockers` stops at the fast preflight (dirty tree) without starting a scanner; the claimed-green ledger never counts it", async () => {
  reset();
  commit(cfgOf([mark("blk", { phase: "blockers" })]));
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify(cfgOf([mark("blk", { phase: "blockers" })]), null, 1));
  const r = await quiet(() => runGate(["blockers", "--root", repo], SEAMS));
  assert.equal(r.code, 1); assert.deepEqual(started(), []); assert.match(r.text, /working-tree-dirty/); assert.match(r.text, /no scanner was started/);
  g(["checkout", "--", "maple.config.json"]);
  assert.equal(recordGateRun(["blockers", "--root", repo], 0, { cwd: repo }), null);
});

await t("`--live` is only a blockers option: `preflight --live` is refused; `blockers --live` with no liveScan configured says so and passes", async () => {
  commit(cfgOf([mark("blk", { phase: "blockers" })]));
  const bad = await quiet(() => runGate(["preflight", "--live", "--root", repo], SEAMS));
  assert.equal(bad.code, 2); assert.match(bad.text, /use `blockers --live`/);
  const ok = await quiet(() => runGate(["blockers", "--live", "--root", repo], SEAMS));
  assert.equal(ok.code, 0, ok.text); assert.match(ok.text, /liveScan is not configured/);
});

const LIVE = { targets: [{ id: "app", url: "https://app.example.com/" }], callOriginationExcludes: [], noCallOriginationRoutes: true, guards: { noRealCustomerCredentials: true, noPstnCalls: true } };
const upProbe = async () => ({ status: 200, headers: {}, body: "<html>ok</html>" });
const fetchWith = (headers) => async () => new Response("ok", { status: 200, headers: { "content-type": "text/html", "strict-transport-security": "max-age=31536000", ...headers } });

await t("livePreflight: reachability + anonymous exposure probes only; leaked header fails, clean passes, down target fails, and it NEVER writes a live-scan record", async () => {
  commit(cfgOf([mark("blk", { phase: "blockers" })], { liveScan: LIVE }));
  const pd = normalize(JSON.parse(readFileSync(join(repo, "maple.config.json"), "utf8")));
  const before = liveScans(repo).length;
  const bad = await livePreflight({ root: repo, pd, probe: upProbe, fetchImpl: fetchWith({ "x-powered-by": "Express" }) });
  assert.equal(bad.ok, false); assert.ok(bad.findings.some((f) => f.id === "exposure:x-powered-by"));
  assert.match(bad.lines.join("\n"), /ZAP scan .* was NOT run/);
  const clean = await livePreflight({ root: repo, pd, probe: upProbe, fetchImpl: fetchWith({}) });
  assert.equal(clean.ok, true, JSON.stringify(clean.findings));
  const down = await livePreflight({ root: repo, pd, probe: async () => ({ status: 530, headers: { server: "cloudflare" }, body: "error code: 1033" }), fetchImpl: fetchWith({}) });
  assert.equal(down.ok, false); assert.ok(down.findings.some((f) => /target-down/.test(f.id)));
  assert.equal(liveScans(repo).length, before, "no live-scan record: a quick check can never clear deploy debt");
});

await t("judgeLive: a blocking exposure finding blocks BEFORE ZAP, and ranChecks [] never reports a ZAP-scoped decision as stale", () => {
  const pd = normalize(JSON.parse(readFileSync(join(repo, "maple.config.json"), "utf8")));
  const f = { check: "live-scan", id: "exposure:x-powered-by", severity: "medium", message: "X-Powered-By: Express", location: "https://app.example.com/" };
  const early = judgeLive([f], { root: repo, pd, ls: pd.liveScan, ranChecks: [] });
  assert.deepEqual(early.all.map((x) => x.id), ["exposure:x-powered-by"]);
  assert.deepEqual(judgeLive([], { root: repo, pd, ls: pd.liveScan, ranChecks: [] }).all, []);
});

await t("no run workspace is left behind by the blockers command", () => {
  const runs = join(g(["rev-parse", "--git-common-dir"]).replace(/^\.git$/, join(repo, ".git")), "maple", "predeploy", "runs");
  const left = existsSync(runs) ? readdirSync(runs).filter((d) => existsSync(join(runs, d, "tree"))) : [];
  assert.deepEqual(left, []);
});

rmSync(base, { recursive: true, force: true });
console.log(`\n${n} phases tests passed`);
