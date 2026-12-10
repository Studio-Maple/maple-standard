/**
 * headers-live.test.mjs - the live header blocker (#T33): rule 10035 (HSTS not set) found in seconds, before ZAP, under ZAP's own
 * finding identity. Real HTTP against a fake server on 127.0.0.1 (ephemeral port); the https:// target URL is rewritten to it by the
 * injected fetch, so no real site is ever contacted. No Docker: the ZAP run is a recording fake.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hstsFinding, liveHeaders } from "./headers-live.mjs";
import { normalize } from "./config.mjs";
import { parseOutput } from "./parsers.mjs";
import { probeTarget } from "./targetcheck.mjs";
import { judgeLive, livePreflight, scan } from "./livescan.mjs";
import { liveScans } from "./state.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const base = mkdtempSync(join(tmpdir(), "predeploy-headers-"));
process.env.MAPLE_GATE_LOCK_DIR = join(base, "lock");
const repo = join(base, "repo");
const g = (args) => { const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" }); assert.equal(r.status, 0, args.join(" ") + r.stderr); return r.stdout.trim(); };
spawnSync("git", ["init", "-q", repo]);
g(["config", "user.email", "t@t"]); g(["config", "user.name", "t"]); g(["config", "commit.gpgsign", "false"]); g(["checkout", "-q", "-b", "main"]);

// --- the fake server: `mode` decides what every request gets ---
let mode = { status: 200, headers: {} };
const server = createServer((req, res) => { res.writeHead(mode.status, { "content-type": "text/html", ...mode.headers }); res.end("ok"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const rewrite = (url) => String(url).replace(/^https?:\/\/app\.example\.com/, `http://127.0.0.1:${PORT}`);
const fetchImpl = (url, init) => fetch(rewrite(url), init);
const probe = (u, o) => probeTarget(u, { ...o, fetchImpl });
const HSTS = { "strict-transport-security": "max-age=31536000; includeSubDomains" };

const target = (url = "https://app.example.com/") => ({ id: "app", url });
const LIVE = (url) => ({ targets: [target(url)], callOriginationExcludes: [], noCallOriginationRoutes: true, guards: { noRealCustomerCredentials: true, noPstnCalls: true } });
const today = new Date();
const inDays = (d) => new Date(today.getTime() + d * 86400000).toISOString().slice(0, 10);
const setup = (live, allowlist, decisions) => {
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ project: { name: "t", slug: "t" }, predeploy: { checks: [{ id: "c", command: "node -e 0" }], exposure: { optOut: { bundle: { decision: "D161", why: "fixture repo: no web build to scan (the D072 opt-out path)" } } }, liveScan: live } }, null, 2));
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(repo, "docs/decisions.md"), "# Decisions\n\n## D161 | 2026-10-01 | Test\nbody\n");
  const al = join(repo, "predeploy-allowlist.json");
  if (allowlist) writeFileSync(al, JSON.stringify({ version: 1, entries: allowlist }, null, 2)); else rmSync(al, { force: true });
  const dc = join(repo, "predeploy-decisions.json");
  if (decisions) writeFileSync(dc, JSON.stringify({ version: 1, entries: decisions }, null, 2)); else rmSync(dc, { force: true });
  g(["add", "-A"]); g(["commit", "-q", "-m", "c", "--allow-empty"]);
  return normalize(JSON.parse(readFileSync(join(repo, "maple.config.json"), "utf8")));
};
const quiet = async (fn) => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { console.log = l; console.error = e; } };
const pre = (pd) => livePreflight({ root: repo, pd, probe, fetchImpl });

await t("header missing on an HTTPS target: finding with rule 10035 and the target's host", async () => {
  const pd = setup(LIVE());
  mode = { status: 200, headers: {} };
  const r = await pre(pd);
  assert.equal(r.ok, false);
  const f = r.findings.find((x) => x.id === "zap-10035");
  assert.ok(f, JSON.stringify(r.findings));
  assert.equal(f.check, "live-scan"); assert.equal(f.severity, "low");
  assert.ok(new URL(f.location).host === "app.example.com");
});

await t("header present: no finding", async () => {
  const pd = setup(LIVE());
  mode = { status: 200, headers: HSTS };
  const r = await pre(pd);
  assert.equal(r.ok, true, JSON.stringify(r.findings));
});

await t("plain-HTTP target: no finding (ZAP's rule only applies to HTTPS responses)", async () => {
  const pd = setup(LIVE("http://app.example.com/"));
  mode = { status: 200, headers: {} };
  const r = await pre(pd);
  assert.equal(r.ok, true, JSON.stringify(r.findings));
  assert.match(r.lines.join("\n"), /plain HTTP/);
});

await t("redirects follow ZAP's exemption: relative / same-host https Location is exempt; http or another host is flagged; no Location is never flagged", () => {
  const url = "https://app.example.com/";
  const f = (status, location) => hstsFinding({ url, status, headers: location ? { location } : {} });
  assert.equal(f(301, "/login"), null);
  assert.equal(f(301, "https://app.example.com/login"), null);
  assert.equal(f(301, "https://app.example.com:443/x"), null);
  assert.ok(f(301, "http://app.example.com/"));
  assert.ok(f(302, "https://other.example.com/"));
  assert.ok(f(301, "https://app.example.com:8443/"));
  assert.equal(f(301, null), null);
  assert.ok(f(200, null));
});

const entryFor = (location, over = {}) => ({ check: "live-scan", id: "zap-10035", location, reason: "accepted for the fixture host", owner: "tester", expires: inDays(30), ...over });
const zapFinding = (uri) => {
  const rep = JSON.stringify({ site: [{ "@name": "https://app.example.com", alerts: [{ pluginid: "10035", name: "Strict-Transport-Security Header Not Set", riskcode: "1", instances: [{ uri }, { uri: "https://app.example.com/" }] }] }] });
  return parseOutput("zap-json", { reports: ["r"], readReport: () => rep }).map((f) => ({ ...f, check: "live-scan" }))[0];
};

await t("identity: same check/id/severity/message shape as the ZAP finding even when ZAP's instances[0] is another URL; the finding location is the normalised target URL", () => {
  const zap = zapFinding("https://app.example.com/robots.txt");
  const mine = hstsFinding({ url: "https://app.example.com", status: 200, headers: {} });
  for (const k of ["check", "id", "severity"]) assert.deepEqual(mine[k], zap[k], k);
  assert.equal(mine.message, zap.message.replace("(2 instances)", "(1 instance)"));
  assert.equal(mine.location, "https://app.example.com/", "bare origin is normalised with new URL().href");
});

await t("an entry written for the ZAP finding at ANY url on the host: the pre-check raises nothing (note, defers to ZAP), and the entry is valid for the ZAP finding", async () => {
  const zap = zapFinding("https://app.example.com/robots.txt");
  mode = { status: 200, headers: {} };
  for (const [name, target, loc] of [
    ["path-scoped", "https://app.example.com/", "https://app.example.com/robots.txt"],
    ["trailing slash entry vs slashless target", "https://app.example.com", "https://app.example.com/"],
    ["slashless entry vs trailing-slash target", "https://app.example.com/", "https://app.example.com"],
    ["bare host", "https://app.example.com/", "app.example.com"],
    ["host plus path substring", "https://app.example.com/", "app.example.com/robots.txt"],
    ["target with a path", "https://app.example.com/app/", "https://app.example.com/robots.txt"],
  ]) {
    const pd = setup(LIVE(target), [entryFor(loc)]);
    const j = judgeLive([zap], { root: repo, pd, ls: pd.liveScan, ranChecks: [] });
    if (loc !== "app.example.com/robots.txt") assert.deepEqual(j.all, [], name + ": entry must suppress the ZAP finding " + JSON.stringify(j.all)); // (the substring form matches ZAP's uri by containment too)
    const r = await pre(pd);
    assert.equal(r.ok, true, name + " " + JSON.stringify(r.findings));
    assert.match(r.lines.join("\n"), /has an exception; left to the ZAP run/, name);
  }
});

await t("a decision entry for another instance on the host (and a rule-wide one) defers; an expired decision or an entry for a different host does not", async () => {
  mode = { status: 200, headers: {} };
  const dec = (scope, over = {}) => ({ scanner: "live-scan", rule: "zap-10035", scope, decision: "D161", why: "accepted for the fixture host", reviewed: inDays(0), ...over });
  const ids = async (pd) => (await pre(pd)).findings.map((f) => f.id);
  assert.equal((await ids(setup(LIVE(), null, [dec("https://app.example.com/robots.txt")]))).includes("zap-10035"), false);
  assert.equal((await ids(setup(LIVE(), null, [dec("*", { maxSeverity: "low" })]))).includes("zap-10035"), false);
  assert.equal((await ids(setup(LIVE(), null, [dec("https://app.example.com/x", { expires: inDays(-1), reviewed: inDays(-5) })]))).includes("zap-10035"), true, "expired decision");
  assert.equal((await ids(setup(LIVE(), [entryFor("https://other.example.com/")]))).includes("zap-10035"), true, "different host");
  assert.equal((await ids(setup(LIVE(), [entryFor("other.example.com")]))).includes("zap-10035"), true, "different bare host");
  assert.equal((await ids(setup(LIVE(), [entryFor("https://app.example.com/", { id: "zap-10020" })]))).includes("zap-10035"), true, "different rule");
});

await t("the pre-check only reads the exception files: they are byte-identical and the judge's verdict on them is unchanged", async () => {
  const pd = setup(LIVE(), [entryFor("https://app.example.com/robots.txt")]);
  const before = readFileSync(join(repo, "predeploy-allowlist.json"), "utf8");
  const verdict = () => JSON.stringify(judgeLive([zapFinding("https://app.example.com/robots.txt")], { root: repo, pd, ls: pd.liveScan, ranChecks: [] }));
  const v0 = verdict();
  mode = { status: 200, headers: {} };
  await pre(pd);
  assert.equal(readFileSync(join(repo, "predeploy-allowlist.json"), "utf8"), before);
  assert.equal(verdict(), v0);
});

await t("bare-origin target and target with a path both raise, location normalised, host right", async () => {
  mode = { status: 200, headers: {} };
  for (const [url, loc] of [["https://app.example.com", "https://app.example.com/"], ["https://app.example.com/app/login", "https://app.example.com/app/login"]]) {
    const r = await pre(setup(LIVE(url)));
    const f = r.findings.find((x) => x.id === "zap-10035");
    assert.ok(f, url); assert.equal(f.location, loc);
  }
});

await t("a 4xx/5xx probe response (possible bot challenge) is never a finding: note, left to ZAP", async () => {
  for (const status of [403, 429, 503]) {
    mode = { status, headers: {} };
    const h = await liveHeaders(setup(LIVE()).liveScan, { fetchImpl });
    assert.ok(!h.findings.some((f) => f.id === "zap-10035"), String(status));
    if (status === 403 || status === 429) assert.match(h.notes.join("\n"), /bot challenge.*left to the ZAP run/);
  }
});

await t("end to end through the fake server: relative Location redirect is exempt; cross-host Location is flagged", async () => {
  const pd = setup(LIVE());
  mode = { status: 301, headers: { location: "/login" } };
  assert.ok(!(await liveHeaders(pd.liveScan, { fetchImpl })).findings.length);
  mode = { status: 302, headers: { location: "https://other.example.com/" } };
  assert.deepEqual((await liveHeaders(pd.liveScan, { fetchImpl })).findings.map((f) => f.id), ["zap-10035"]);
  mode = { status: 301, headers: { location: "http://app.example.com/" } };
  assert.deepEqual((await liveHeaders(pd.liveScan, { fetchImpl })).findings.map((f) => f.id), ["zap-10035"]);
});

await t("a context pattern that does not compile in JS (Java-only syntax) is skipped with an honest note, never flagged", async () => {
  mode = { status: 200, headers: {} };
  const ls = { targets: [target()], extraExcludes: ["(?i)^https://app\\.example\\.com/private"] };
  const h = await liveHeaders(ls, { fetchImpl });
  assert.deepEqual(h.findings, []);
  assert.match(h.notes.join("\n"), /could not evaluate the ZAP context pattern in this pre-check; left to the ZAP run/);
});

await t("an expired allowlist entry for it does not suppress: finding plus allowlist-expired", async () => {
  const entry = { check: "live-scan", id: "zap-10035", location: "app.example.com", reason: "accepted for the fixture host", owner: "tester", expires: "2020-01-01" };
  const pd = setup(LIVE(), [entry]);
  mode = { status: 200, headers: {} };
  const r = await pre(pd);
  const ids = r.findings.map((f) => f.id);
  assert.ok(ids.includes("zap-10035") && ids.includes("allowlist-expired"), ids.join(","));
});

await t("unreachable target: reachability outcome (target-down), never a header finding", async () => {
  const pd = setup(LIVE());
  const dead = createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const deadPort = dead.address().port; await new Promise((r) => dead.close(r));
  const deadFetch = (url, init) => fetch(String(url).replace(/^https:\/\/app\.example\.com/, `http://127.0.0.1:${deadPort}`), init);
  const r = await livePreflight({ root: repo, pd, probe: (u, o) => probeTarget(u, { ...o, fetchImpl: deadFetch }), fetchImpl: deadFetch });
  assert.ok(r.findings.some((f) => f.id === "target-down:app"));
  assert.ok(!r.findings.some((f) => f.id === "zap-10035"));
  // the header check on its own: an error on its GET is the same target-down finding, not a header finding
  const h = await liveHeaders(pd.liveScan, { fetchImpl: deadFetch });
  assert.deepEqual(h.findings.map((f) => f.id), ["target-down:app"]);
});

await t("auth-header targets and excluded URLs are skipped (an anonymous GET would not be what ZAP sees)", async () => {
  mode = { status: 200, headers: {} };
  const authed = { targets: [{ ...target(), headers: [{ name: "X-Scan", credentialRef: "ref" }] }] };
  assert.deepEqual((await liveHeaders(authed, { fetchImpl })).findings, []);
  const excl = { targets: [target()], callOriginationExcludes: ["^/$"] };
  assert.deepEqual((await liveHeaders(excl, { fetchImpl })).findings, []);
});

await t("run order: a header finding stops the run BEFORE ZAP (blockers-first record); a clean pass starts ZAP", async () => {
  let zapRuns = 0;
  const docker = { usable: () => ({ ok: true }), imagePresent: () => true, run: () => { zapRuns++; return { status: 0, stdout: "", stderr: "" }; } };
  const runDir = join(base, "run"); mkdirSync(runDir, { recursive: true });
  const go = (pd) => quiet(() => scan({ args: { dryRun: false, json: false, probe, fetchImpl, docker }, root: repo, pd, ls: pd.liveScan, runDir, runName: "t" }));
  let pd = setup(LIVE());
  mode = { status: 200, headers: {} };
  assert.equal(await go(pd), 1);
  assert.equal(zapRuns, 0, "ZAP must not be invoked");
  let rec = liveScans(repo).at(-1);
  assert.equal(rec.outcome, "blockers-first"); assert.equal(rec.zapSkipped, true); assert.equal(rec.status, "fail");
  assert.ok(rec.findings.some((f) => f.id === "zap-10035"));
  mode = { status: 200, headers: HSTS };
  pd = setup(LIVE());
  await go(pd);
  assert.equal(zapRuns, 1, "a clean quick check still runs ZAP");
  assert.ok(liveScans(repo).at(-1).outcome !== "blockers-first");
});

server.close();
rmSync(base, { recursive: true, force: true });
console.log(`\n${n} headers-live tests passed`);
