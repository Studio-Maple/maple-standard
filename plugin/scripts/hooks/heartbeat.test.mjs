#!/usr/bin/env node
// heartbeat beta contract: role helper, hook (stubbed sender), sender request shape, and one real-process chain
// (hook -> maple-secret -> send.mjs -> local stub server, token via MAPLE_CRED_ env, a fake value). Never a real token.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../../hooks/heartbeat.mjs";
import { main as roleMain } from "../heartbeat/role.mjs";
import { buildRequest, send } from "../heartbeat/send.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "..", "..", "hooks", "heartbeat.mjs");
const ROLE = join(HERE, "..", "heartbeat", "role.mjs");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...a], { encoding: "utf8" });
const HB = (extra = {}) => ({ url: "https://monitor.example.test/beat", credential: "FAKE_HB_CRED", ...extra });
function repo(heartbeat) {
  const root = mkdtempSync(join(tmpdir(), "hb-"));
  git(root, "init", "-q");
  writeFileSync(join(root, "maple.config.json"), JSON.stringify({ project: { name: "Proj", slug: "proj" }, ...(heartbeat ? { heartbeat } : {}) }));
  writeFileSync(join(root, "a.txt"), "x");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "i");
  return root;
}
const setRole = (root, role, sid = "abcdef123456", name) =>
  roleMain(["set", role, ...(name ? ["--name", name] : []), "--session", sid, "--cwd", root]);
const jl = (p) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const events = (root) => jl(join(root, ".maple", "heartbeat-events.jsonl"));
const clean = (...r) => r.forEach((x) => rmSync(x, { recursive: true, force: true }));
const T0 = Date.parse("2026-12-07T10:00:00Z");
const at = (sec) => () => new Date(T0 + sec * 1000);
const stub = (verdict = "sent", httpStatus = 200) => { const calls = []; const f = (cfg, p) => { calls.push({ cfg, p }); return { verdict, httpStatus }; }; f.calls = calls; return f; };
const input = (root, extra = {}) => ({ session_id: "abcdef123456", cwd: root, hook_event_name: "UserPromptSubmit", ...extra });

// ---- role.mjs ----
await t("role set writes the record from a worktree into the MAIN checkout's file; set again overwrites", () => {
  const root = repo(HB());
  const wt = join(root, ".worktrees", "w1");
  git(root, "worktree", "add", "-q", wt, "-b", "agent/w1");
  const r = roleMain(["set", "pm", "--name", "Alpha", "--session", "s-1", "--cwd", wt]);
  assert.equal(r.code, 0);
  const rows = JSON.parse(readFileSync(join(root, ".maple", "session-roles.json"), "utf8"));
  assert.equal(existsSync(join(wt, ".maple")), false);
  assert.deepEqual(Object.keys(rows[0]), ["sessionId", "role", "label", "cwd", "ts"]);
  assert.equal(rows[0].role, "pm"); assert.equal(rows[0].label, "Alpha"); assert.equal(rows[0].cwd, wt);
  roleMain(["set", "lead", "--session", "s-1", "--cwd", wt]);
  roleMain(["set", "steward", "--session", "s-2", "--cwd", wt]);
  const after = JSON.parse(readFileSync(join(root, ".maple", "session-roles.json"), "utf8"));
  assert.equal(after.length, 2);
  assert.equal(after.find((x) => x.sessionId === "s-1").role, "lead"); assert.equal(after.find((x) => x.sessionId === "s-1").label, null);
  clean(root);
});
await t("role usage errors exit 2: bad role, no session, bad flag, outside git; CLI uses CLAUDE_SESSION_ID", () => {
  const root = repo(HB());
  assert.equal(roleMain(["set", "boss", "--session", "s", "--cwd", root]).code, 2);
  assert.equal(roleMain(["set", "pm", "--cwd", root], { env: {} }).code, 2);
  assert.equal(roleMain(["set", "pm", "--bogus", "x", "--session", "s", "--cwd", root]).code, 2);
  assert.equal(roleMain(["get", "pm"]).code, 2);
  const plain = mkdtempSync(join(tmpdir(), "hb-nogit-"));
  assert.equal(roleMain(["set", "pm", "--session", "s", "--cwd", plain]).code, 2);
  const r = spawnSync(process.execPath, [ROLE, "set", "nested"], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDE_SESSION_ID: "env-sid" } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(readFileSync(join(root, ".maple", "session-roles.json"), "utf8"))[0].sessionId, "env-sid");
  clean(root, plain);
});

// ---- hook ----
await t("inert without a heartbeat block / config / git: no send, no files", () => {
  const a = repo(undefined); setRole(a, "pm");
  const s = stub();
  assert.equal(run(input(a), { send: s }).out, null);
  assert.equal(s.calls.length, 0); assert.equal(existsSync(join(a, ".maple", "heartbeat-events.jsonl")), false);
  const plain = mkdtempSync(join(tmpdir(), "hb-nogit-"));
  assert.equal(run({ session_id: "x", cwd: plain }, { send: s }).out, null);
  clean(a, plain);
});
await t("a bad config (http non-localhost url, no credential) is inert", () => {
  for (const hb of [HB({ url: "http://evil.example.test/x" }), HB({ url: "not a url" }), { url: "https://x.test" }]) {
    const r = repo(hb); setRole(r, "pm");
    const s = stub(); run(input(r), { send: s });
    assert.equal(s.calls.length, 0); clean(r);
  }
});
await t("no role / unlisted role means no send (and leaves no trace)", () => {
  const root = repo(HB());
  const s = stub();
  run(input(root), { send: s });
  setRole(root, "nested");
  run(input(root), { send: s });
  assert.equal(s.calls.length, 0);
  assert.deepEqual(events(root), []);
  assert.equal(existsSync(join(root, ".maple", "heartbeat")), false);
  assert.equal(run({ cwd: root }, { send: s }).out, null); // no session id at all
  clean(root);
});
await t("role set -> sends once; payload shape; monitor name uses label, else the short session id", () => {
  const root = repo(HB());
  setRole(root, "pm", "abcdef123456", "Alpha Team");
  const s = stub();
  assert.equal(run(input(root, { hook_event_name: "SessionStart" }), { send: s, now: at(0) }).out, null);
  const { cfg, p } = s.calls[0];
  assert.equal(cfg.url, "https://monitor.example.test/beat"); assert.equal(cfg.credential, "FAKE_HB_CRED");
  assert.deepEqual(Object.keys(p), ["monitor", "sessionId", "project", "role", "label", "ts", "event"]);
  assert.deepEqual(p, { monitor: "proj-pm-alpha-team", sessionId: "abcdef123456", project: "proj", role: "pm", label: "Alpha Team", ts: "2026-12-07T10:00:00.000Z", event: "SessionStart" });
  setRole(root, "lead", "zzzzzzzz9999");
  run(input(root, { session_id: "zzzzzzzz9999" }), { send: s, now: at(0) });
  assert.equal(s.calls[1].p.monitor, "proj-lead-zzzzzzzz"); assert.equal(s.calls[1].p.label, null);
  const [e] = events(root);
  assert.deepEqual(Object.keys(e), ["ts", "sessionId", "role", "monitor", "verdict", "httpStatus"]);
  assert.equal(e.verdict, "sent"); assert.equal(e.httpStatus, 200);
  clean(root);
});
await t("throttle: at most one send per minIntervalSec per session (default 240), independent per session", () => {
  const root = repo(HB());
  setRole(root, "pm"); setRole(root, "lead", "other-session");
  const s = stub();
  run(input(root), { send: s, now: at(0) });
  run(input(root), { send: s, now: at(100) });
  run(input(root), { send: s, now: at(239) });
  assert.equal(s.calls.length, 1);
  run(input(root, { session_id: "other-session" }), { send: s, now: at(100) });
  assert.equal(s.calls.length, 2);
  run(input(root), { send: s, now: at(240) });
  assert.equal(s.calls.length, 3);
  assert.deepEqual(events(root).map((e) => e.verdict), ["sent", "throttled", "throttled", "sent", "sent"]);
  const root2 = repo(HB({ minIntervalSec: 10 })); setRole(root2, "pm");
  const s2 = stub();
  run(input(root2), { send: s2, now: at(0) }); run(input(root2), { send: s2, now: at(11) });
  assert.equal(s2.calls.length, 2);
  clean(root, root2);
});
await t("custom roles and events path are honored", () => {
  const root = repo(HB({ roles: ["steward"], events: "state/hb.jsonl" }));
  setRole(root, "pm"); setRole(root, "steward", "st-1");
  const s = stub();
  run(input(root), { send: s }); run(input(root, { session_id: "st-1" }), { send: s });
  assert.equal(s.calls.length, 1);
  assert.equal(jl(join(root, "state", "hb.jsonl")).length, 1);
  clean(root);
});
await t("failures (401 / 500 / timeout / throw) fail open: no output, event failed with status", () => {
  for (const [res, status] of [[{ verdict: "failed", httpStatus: 401 }, 401], [{ verdict: "failed", httpStatus: 500 }, 500], [{ verdict: "failed", httpStatus: null }, null]]) {
    const root = repo(HB()); setRole(root, "pm");
    assert.equal(run(input(root), { send: () => res, now: at(0) }).out, null);
    const [e] = events(root); assert.equal(e.verdict, "failed"); assert.equal(e.httpStatus, status);
    clean(root);
  }
  const root = repo(HB()); setRole(root, "pm");
  assert.equal(run(input(root), { send: () => { throw new Error("boom"); } }).out, null);
  assert.equal(events(root)[0].verdict, "failed");
  clean(root);
});
await t("3 consecutive failures show the warning exactly once per session; a success resets the count", () => {
  const root = repo(HB()); setRole(root, "pm");
  const bad = () => ({ verdict: "failed", httpStatus: 500 });
  const outs = [0, 300, 600, 900, 1200].map((s) => run(input(root), { send: bad, now: at(s) }).out);
  assert.deepEqual(outs.map((o) => o?.systemMessage ?? null), [null, null, "heartbeat (beta): can't reach the monitor", null, null]);
  const r2 = repo(HB()); setRole(r2, "pm");
  const seq = ["failed", "failed", "sent", "failed", "failed"];
  const o2 = seq.map((v, i) => run(input(r2), { send: () => ({ verdict: v, httpStatus: null }), now: at(i * 300) }).out);
  assert.ok(o2.every((o) => o === null));
  clean(root, r2);
});
await t("no-credential is logged and fails open without counting toward the warning", () => {
  const root = repo(HB()); setRole(root, "pm");
  const outs = [0, 300, 600, 900].map((s) => run(input(root), { send: () => ({ verdict: "no-credential", httpStatus: null }), now: at(s) }).out);
  assert.ok(outs.every((o) => o === null));
  assert.deepEqual([...new Set(events(root).map((e) => e.verdict))], ["no-credential"]);
  clean(root);
});

await t("SessionEnd sends one bye beat: same payload shape, bypasses the throttle, no warning on failure", () => {
  const root = repo(HB()); setRole(root, "pm", "abcdef123456", "Alpha");
  const s = stub();
  run(input(root, { hook_event_name: "Stop" }), { send: s, now: at(0) });
  assert.equal(run(input(root, { hook_event_name: "SessionEnd" }), { send: s, now: at(5) }).out, null); // 5 s later: inside the throttle window
  assert.equal(s.calls.length, 2);
  assert.deepEqual(Object.keys(s.calls[1].p), ["monitor", "sessionId", "project", "role", "label", "ts", "event"]);
  assert.equal(s.calls[1].p.event, "bye"); assert.equal(s.calls[1].p.monitor, "proj-pm-alpha");
  assert.deepEqual(events(root).map((e) => e.verdict), ["sent", "sent"]);
  const bad = repo(HB()); setRole(bad, "pm");
  const fail = () => ({ verdict: "failed", httpStatus: 500 });
  const outs = [0, 1, 2, 3].map((i) => run(input(bad, { hook_event_name: "SessionEnd" }), { send: fail, now: at(i) }).out);
  assert.ok(outs.every((o) => o === null)); // bye failures never warn (nobody is there to read it)
  clean(root, bad);
});
await t("SessionEnd with no role / unlisted role / no config sends nothing", () => {
  const root = repo(HB()); const s = stub();
  run(input(root, { hook_event_name: "SessionEnd" }), { send: s });
  setRole(root, "nested");
  run(input(root, { hook_event_name: "SessionEnd" }), { send: s });
  const off = repo(undefined); setRole(off, "pm");
  run(input(off, { hook_event_name: "SessionEnd" }), { send: s });
  assert.equal(s.calls.length, 0); assert.deepEqual(events(root), []);
  clean(root, off);
});
await t("SessionEnd fails open: sender throws -> no output, failed event; real process exits 0 with no output", () => {
  const root = repo(HB()); setRole(root, "pm");
  assert.equal(run(input(root, { hook_event_name: "SessionEnd" }), { send: () => { throw new Error("boom"); } }).out, null);
  assert.equal(events(root)[0].verdict, "failed");
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input(root, { hook_event_name: "SessionEnd", cwd: root })), encoding: "utf8", env: { ...process.env, USERPROFILE: tmpdir() } });
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  clean(root);
});

// ---- sender ----
await t("sender: Bearer header from HEARTBEAT_TOKEN, JSON body, url rules; fetch stubbed", async () => {
  const payload = { monitor: "m" };
  const req = buildRequest({ url: "https://x.test/b", payload }, { HEARTBEAT_TOKEN: "FAKE-TOKEN" });
  assert.equal(req.init.method, "POST"); assert.equal(req.init.headers.authorization, "Bearer FAKE-TOKEN"); assert.equal(req.init.body, JSON.stringify(payload));
  assert.equal(buildRequest({ url: "https://x.test", payload }, {}), null);
  assert.equal(buildRequest({ url: "http://x.test", payload }, { HEARTBEAT_TOKEN: "t" }), null);
  assert.ok(buildRequest({ url: "http://localhost:3000/b", payload }, { HEARTBEAT_TOKEN: "t" }));
  let seen;
  const ok = await send({ url: "https://x.test/b", payload }, { env: { HEARTBEAT_TOKEN: "FAKE-TOKEN" }, fetchImpl: async (u, i) => { seen = { u, i }; return { ok: true, status: 204 }; } });
  assert.deepEqual(ok, { code: 0, status: 204 }); assert.equal(seen.i.headers.authorization, "Bearer FAKE-TOKEN");
  assert.deepEqual(await send({ url: "https://x.test", payload }, { env: { HEARTBEAT_TOKEN: "t" }, fetchImpl: async () => ({ ok: false, status: 401 }) }), { code: 3, status: 401 });
  assert.deepEqual(await send({ url: "https://x.test", payload }, { env: { HEARTBEAT_TOKEN: "t" }, fetchImpl: async () => { throw new Error("timeout"); } }), { code: 4 });
  assert.deepEqual(await send(null, { env: { HEARTBEAT_TOKEN: "t" } }), { code: 5 });
});

// ---- real chain: hook process -> maple-secret -> send.mjs -> local stub server ----
const runHook = (inp, env) => new Promise((resolveP) => {
  const c = spawn(process.execPath, [HOOK], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (err += d));
  c.on("close", (code) => resolveP({ code, out, err }));
  c.stdin.end(JSON.stringify(inp));
});
async function serve(status) {
  const seen = [];
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d));
    req.on("end", () => { seen.push({ auth: req.headers.authorization, body: b }); res.statusCode = status; res.end("{}"); });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, seen, url: `http://127.0.0.1:${srv.address().port}/beat` };
}
await t("end to end through maple-secret: 200 -> sent with the Bearer token; 401 -> failed; missing credential -> no-credential", async () => {
  const FAKE = "fake-token-for-test-0000";
  const ok = await serve(200);
  const root = repo(HB({ url: ok.url })); setRole(root, "pm");
  let r = await runHook(input(root), { MAPLE_CRED_FAKE_HB_CRED: FAKE });
  assert.equal(r.code, 0); assert.equal(r.out, "");
  assert.equal(ok.seen.length, 1); assert.equal(ok.seen[0].auth, `Bearer ${FAKE}`);
  assert.equal(JSON.parse(ok.seen[0].body).monitor, "proj-pm-abcdef12");
  assert.equal(events(root)[0].verdict, "sent"); assert.equal(events(root)[0].httpStatus, 200);
  assert.ok(!readFileSync(join(root, ".maple", "heartbeat-events.jsonl"), "utf8").includes(FAKE));
  ok.srv.close(); clean(root);

  const bad = await serve(401);
  const r2 = repo(HB({ url: bad.url })); setRole(r2, "pm");
  r = await runHook(input(r2), { MAPLE_CRED_FAKE_HB_CRED: FAKE });
  assert.equal(r.code, 0); assert.equal(r.out, "");
  assert.equal(events(r2)[0].verdict, "failed"); assert.equal(events(r2)[0].httpStatus, 401);
  bad.srv.close(); clean(r2);

  const r3 = repo(HB()); setRole(r3, "pm");
  const env = { ...process.env }; delete env.MAPLE_CRED_FAKE_HB_CRED;
  const res = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input(r3)), encoding: "utf8", env: { ...env, PATH: env.PATH, USERPROFILE: tmpdir() } });
  assert.equal(res.status, 0);
  assert.ok(["no-credential", "failed"].includes(events(r3)[0].verdict), events(r3)[0].verdict); // no Credential Manager entry named FAKE_HB_CRED
  clean(r3);
});
await t("fail open on bad stdin", () => {
  const r = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
});

console.log(`\n${n} heartbeat checks passed`);
