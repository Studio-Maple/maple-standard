#!/usr/bin/env node
// chapter-end contract (D092): transcript token measurement, the once-per-crossing trigger hook, the PreCompact
// checkpoint hook (fail open), the missions fetcher and the hooks.json wiring. Real processes + real temp git repos where
// it matters; the desk and the credential store are never touched. Plain node, exits non-zero on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { message, run as trigger } from "../../hooks/chapter-trigger.mjs";
import { run as precompact } from "../../hooks/precompact-checkpoint.mjs";
import { collect, lastTaskInProgress, render, sessionStart, spawnMissions } from "../chapter/checkpoint.mjs";
import { buildRequest, fetchMissions, isLoopbackApi } from "../chapter/fetch-missions.mjs";
import { checkpointPath, contextTokens, DEFAULT_THRESHOLD, measureTranscript, parseLines, readState, readTail, thresholdTokens, usageTokens } from "../chapter/lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = join(HERE, "..", "..", "hooks");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...a], { encoding: "utf8" });
const tmp = mkdtempSync(join(tmpdir(), "chapter-"));
const dirs = [tmp];
const mk = (p) => { const d = mkdtempSync(join(tmp, p)); return d; };

const usage = (input, out = 0, cache = 0, read = 0) => ({ input_tokens: input, output_tokens: out, cache_creation_input_tokens: cache, cache_read_input_tokens: read });
const asst = (u, extra = {}, content = []) => JSON.stringify({ type: "assistant", timestamp: "2026-12-07T10:00:00Z", message: { model: "claude-x", usage: u, content }, ...extra });
const boundary = () => JSON.stringify({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preTokens: 1 } });
const PAD = JSON.stringify({ type: "user", message: { content: "x".repeat(400 * 1024) } }); // a transcript is >= 300KB so it gets measured
function transcript(dir, lines, name = "t.jsonl") {
  const p = join(dir, name);
  writeFileSync(p, [PAD, ...lines].join("\n") + "\n");
  return p;
}
function repo() {
  stateDir = mk("state-"); // every test starts with a fresh trigger state
  const root = mk("repo-");
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "x");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "first commit");
  return root;
}
const ev = (root) => { const p = join(root, ".maple", "chapter-events.jsonl"); return existsSync(p) ? parseLines(readFileSync(p, "utf8")) : []; };
const hookIn = (root, p, extra = {}) => ({ session_id: "sess-1", cwd: root, transcript_path: p, hook_event_name: "PreToolUse", ...extra });
const NOENV = {};
let stateDir = mk("state-");

// ---- measurement ----
await t("usageTokens sums input + cache + output, ignores junk", () => {
  assert.equal(usageTokens(usage(2, 400, 3000, 137000)), 140402);
  assert.equal(usageTokens(null), 0);
  assert.equal(usageTokens({ input_tokens: "x", output_tokens: -5 }), 0);
});
await t("contextTokens: last main-chain assistant wins; sidechain, synthetic and API errors are skipped", () => {
  const rows = parseLines([
    asst(usage(1, 0, 0, 100)),
    asst(usage(1, 0, 0, 999), { isSidechain: true }),
    JSON.stringify({ type: "assistant", message: { model: "<synthetic>", usage: usage(1, 0, 0, 888) } }),
    asst(usage(1, 0, 0, 777), { isApiErrorMessage: true }),
    asst(usage(1, 5, 0, 200)),
  ].join("\n"));
  assert.equal(contextTokens(rows), 206);
});
await t("contextTokens: a compaction boundary makes the figure unknown until the next assistant message", () => {
  assert.equal(contextTokens(parseLines([asst(usage(1, 0, 0, 380000)), boundary()].join("\n"))), null);
  assert.equal(contextTokens(parseLines([asst(usage(1, 0, 0, 380000)), boundary(), asst(usage(1, 0, 0, 25000))].join("\n"))), 25001);
  assert.equal(contextTokens([]), null);
});
await t("readTail drops the partial first line; measureTranscript skips small and missing files", () => {
  const d = mk("m-");
  const p = transcript(d, [asst(usage(1, 0, 0, 5000))]);
  assert.equal(measureTranscript(p).tokens, 5001);
  assert.equal(readTail(p, 200).split("\n").filter(Boolean).every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), true);
  const small = join(d, "s.jsonl");
  writeFileSync(small, asst(usage(1, 0, 0, 999999)) + "\n");
  assert.deepEqual(measureTranscript(small), { tokens: null, method: "small" });
  assert.equal(measureTranscript(join(d, "nope.jsonl")).method, "unreadable");
  assert.equal(measureTranscript(undefined).method, "no-transcript");
});
await t("threshold: default 380K, env override, junk ignored", () => {
  assert.equal(DEFAULT_THRESHOLD, 380000);
  assert.equal(thresholdTokens({}), 380000);
  assert.equal(thresholdTokens({ MAPLE_CHAPTER_THRESHOLD: "1000" }), 1000);
  assert.equal(thresholdTokens({ MAPLE_CHAPTER_THRESHOLD: "abc" }), 380000);
  assert.equal(thresholdTokens({ MAPLE_CHAPTER_THRESHOLD: "-5" }), 380000);
});

// ---- trigger ----
await t("trigger: below the threshold stays silent; crossing fires once with the /session-end (chapter) text; no re-fire", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 200000))]);
  assert.equal(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out, null);
  appendFileSync(p, asst(usage(1, 100, 0, 381000)) + "\n");
  const first = trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out;
  assert.equal(first.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(first.hookSpecificOutput.additionalContext, /Run \/session-end now \(chapter\)/);
  assert.match(first.hookSpecificOutput.additionalContext, /381K/);
  for (let i = 0; i < 3; i++) assert.equal(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out, null, "no re-fire on later tool calls");
  assert.equal(readState(stateDir, "sess-1").fired, true);
  assert.deepEqual(ev(root).map((e) => e.verdict), ["fired"]);
});
await t("trigger: UserPromptSubmit uses its own event name; exactly at the threshold fires", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(0, 0, 0, 380000))]);
  const out = trigger(hookIn(root, p, { hook_event_name: "UserPromptSubmit" }), { vars: NOENV, root, stateDir }).out;
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
});
await t("trigger: a compaction boundary (or a drop below the threshold) re-arms it for the next crossing", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 380000))]);
  assert.ok(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out);
  appendFileSync(p, boundary() + "\n");
  assert.equal(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out, null);
  assert.equal(readState(stateDir, "sess-1").fired, false, "boundary reset the state");
  appendFileSync(p, asst(usage(1, 0, 0, 25000)) + "\n" + asst(usage(1, 0, 0, 385000)) + "\n");
  assert.ok(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out, "second crossing fires again");
  appendFileSync(p, asst(usage(1, 0, 0, 100000)) + "\n");
  assert.equal(trigger(hookIn(root, p), { vars: NOENV, root, stateDir }).out, null);
  assert.equal(readState(stateDir, "sess-1").fired, false, "falling below re-arms");
  assert.deepEqual(ev(root).map((e) => e.verdict), ["fired", "reset-unknown", "fired", "rearmed"]);
});
await t("trigger: SessionStart compact resets state and points at the checkpoint; clear resets silently; startup is a no-op", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 380000))]);
  trigger(hookIn(root, p), { vars: NOENV, root, stateDir });
  assert.equal(readState(stateDir, "sess-1").fired, true);
  const none = trigger({ session_id: "sess-1", cwd: root, hook_event_name: "SessionStart", source: "compact" }, { vars: NOENV, root, stateDir });
  assert.equal(none.out, null, "no checkpoint file yet, nothing to point at");
  assert.equal(readState(stateDir, "sess-1").fired, false);
  precompact({ session_id: "sess-1", cwd: root, transcript_path: p, trigger: "auto" }, { root, stateDir, missions: () => ({ skip: "test" }) });
  const out = trigger({ session_id: "sess-1", cwd: root, hook_event_name: "SessionStart", source: "compact" }, { vars: NOENV, root, stateDir }).out;
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.ok(out.hookSpecificOutput.additionalContext.includes(checkpointPath(root, "sess-1")));
  assert.equal(trigger({ session_id: "sess-1", cwd: root, hook_event_name: "SessionStart", source: "startup" }, { vars: NOENV, root, stateDir }).out, null);
});
await t("trigger: subagent calls, disabled env, missing session id and garbage never fire or throw", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 390000))]);
  assert.equal(trigger(hookIn(root, p, { agent_id: "sub-1" }), { vars: NOENV, root, stateDir }).out, null);
  assert.equal(trigger(hookIn(root, p), { vars: { MAPLE_CHAPTER_DISABLE: "1" }, root }).out, null);
  assert.equal(trigger(hookIn(root, p, { session_id: "" }), { vars: NOENV, root, stateDir }).out, null);
  assert.equal(trigger({}, { vars: NOENV, root, stateDir }).out, null);
  assert.equal(trigger(hookIn(root, join(root, "missing.jsonl")), { vars: NOENV, root, stateDir }).out, null);
});
await t("trigger: sessions are independent", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 390000))]);
  assert.ok(trigger(hookIn(root, p, { session_id: "a" }), { vars: NOENV, root, stateDir }).out);
  assert.ok(trigger(hookIn(root, p, { session_id: "b" }), { vars: NOENV, root, stateDir }).out);
  assert.equal(trigger(hookIn(root, p, { session_id: "a" }), { vars: NOENV, root, stateDir }).out, null);
});
await t("trigger: real process prints one JSON line, exits 0, and fails open on garbage stdin", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 390000))]);
  const call = (stdin) => spawnSync(process.execPath, [join(HOOKS, "chapter-trigger.mjs")], { input: stdin, encoding: "utf8", cwd: root });
  const sid = "sess-rp-" + process.pid + Date.now(); // default state dir is the real temp dir: never reuse an id across runs
  const r = call(JSON.stringify(hookIn(root, p, { session_id: sid })));
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /session-end/);
  assert.equal(call(JSON.stringify(hookIn(root, p, { session_id: sid }))).stdout, "", "second call silent");
  const bad = call("not json");
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");
  assert.match(message(372000), /auto-compact fires at 400K/);
});

// ---- checkpoint ----
await t("checkpoint: branch, commits since session start, uncommitted files, last in-progress task, skipped missions", () => {
  const root = repo();
  writeFileSync(join(root, "b.txt"), "y"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "second commit");
  writeFileSync(join(root, "a.txt"), "changed"); writeFileSync(join(root, "new.txt"), "n");
  const todos = [{ content: "Write tests", status: "completed", activeForm: "Writing tests" }, { content: "Build hook", status: "in_progress", activeForm: "Building the hook" }];
  const tp = transcript(mk("cp-"), [asst(usage(1, 0, 0, 120000), {}, [{ type: "tool_use", name: "TodoWrite", input: { todos } }])]);
  // session start = the first row timestamp; make it earlier than the commits by rewriting the pad row
  writeFileSync(tp, JSON.stringify({ type: "user", timestamp: "2000-01-01T00:00:00Z", message: { content: "hi" } }) + "\n" + readFileSync(tp, "utf8"));
  const r = precompact({ session_id: "sess-9", cwd: root, transcript_path: tp, trigger: "auto" }, { root, stateDir, missions: () => ({ skip: "no .maplelens/desk.json" }) });
  assert.equal(r.written, checkpointPath(root, "sess-9"));
  const md = readFileSync(r.written, "utf8");
  assert.match(md, /branch: main/);
  assert.match(md, /trigger: auto/);
  assert.match(md, /second commit/);
  assert.match(md, /first commit/);
  assert.match(md, /Uncommitted files \(2\)/);
  assert.match(md, /new\.txt/);
  assert.match(md, /Building the hook/);
  assert.doesNotMatch(md, /Open missions/, "no desk: the section is dropped");
  assert.match(md, /about 120K tokens/);
  assert.deepEqual(ev(root).map((e) => e.verdict), ["checkpoint"]);
  assert.equal(sessionStart(tp), "2000-01-01T00:00:00Z");
  assert.equal(lastTaskInProgress(tp), "Building the hook");
});
await t("checkpoint: no commits since start falls back to the last N; open missions render when the desk answers", () => {
  const root = repo();
  const tp = transcript(mk("cp-"), [asst(usage(1, 0, 0, 1000))]);
  writeFileSync(tp, JSON.stringify({ type: "user", timestamp: "2999-01-01T00:00:00Z", message: { content: "hi" } }) + "\n" + readFileSync(tp, "utf8"));
  const facts = collect({ cwd: root, top: root, root, transcriptPath: tp }, { missions: () => ({ items: [{ id: "m1", status: "running", title: "Ship it" }] }) });
  const md = render(facts, { sessionId: "s", ts: "2026-12-07T00:00:00Z", trigger: "manual", top: root, cwd: root });
  assert.match(md, /none since session start; last 10/);
  assert.match(md, /first commit/);
  assert.match(md, /- m1 \[running\] Ship it/);
  assert.match(md, /Uncommitted files \(0\)/);
  assert.match(md, /\(not determinable/);
});
await t("checkpoint: a missions lookup that throws, or a project without a desk, only skips that section", () => {
  const root = repo();
  const tp = transcript(mk("cp-"), [asst(usage(1, 0, 0, 1000))]);
  assert.match(render(collect({ cwd: root, top: root, root, transcriptPath: tp }, { missions: () => { throw new Error("boom"); } }), { sessionId: "s", ts: "t", top: root, cwd: root }), /^(?![\s\S]*Open missions)/);
  assert.deepEqual(spawnMissions(root, root), { skip: "no .maplelens/desk.json" });
});
await t("precompact: fail open (errors return, never throw; real process exits 0 with no output, error logged)", () => {
  const root = repo();
  const boom = precompact({ session_id: "sess-x", cwd: root, transcript_path: undefined }, { root, git: () => { throw new Error("git exploded"); } });
  assert.equal(boom.written, null);
  assert.match(boom.error, /git exploded/);
  assert.deepEqual(ev(root).map((e) => e.verdict), ["error"]);
  assert.equal(precompact({}, {}).written, null);
  const call = (stdin, cwd) => spawnSync(process.execPath, [join(HOOKS, "precompact-checkpoint.mjs")], { input: stdin, encoding: "utf8", cwd });
  for (const [stdin, cwd] of [["garbage", root], ["{}", root], [JSON.stringify({ session_id: "s2", cwd: tmp }), tmp]]) {
    const r = call(stdin, cwd);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  }
  const ok = call(JSON.stringify({ session_id: "s3", cwd: root, trigger: "manual", hook_event_name: "PreCompact" }), root);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(existsSync(checkpointPath(root, "s3")), "real process wrote the checkpoint");
});
await t("precompact: re-arms the chapter trigger for that session", () => {
  const root = repo();
  const p = transcript(mk("tr-"), [asst(usage(1, 0, 0, 390000))]);
  trigger(hookIn(root, p), { vars: NOENV, root, stateDir });
  assert.equal(readState(stateDir, "sess-1").fired, true);
  precompact({ session_id: "sess-1", cwd: root, transcript_path: p, trigger: "auto" }, { root, stateDir, missions: () => ({ skip: "x" }) });
  assert.equal(readState(stateDir, "sess-1").fired, false);
});

// ---- missions fetcher ----
await t("fetch-missions: loopback only, token from env only, items trimmed", async () => {
  assert.equal(isLoopbackApi("http://127.0.0.1:8797"), true);
  assert.equal(isLoopbackApi("http://localhost:1"), true);
  assert.equal(isLoopbackApi("https://lens.example.com"), false);
  assert.equal(isLoopbackApi("file:///x"), false);
  assert.equal(buildRequest({ api: "http://127.0.0.1:8797" }, {}), null, "no token");
  assert.equal(buildRequest({ api: "https://evil.example" }, { DESK_TOKEN: "FAKE" }), null, "never off the machine");
  const req = buildRequest({ api: "http://127.0.0.1:8797/" }, { DESK_TOKEN: "FAKE" });
  assert.match(req.url, /^http:\/\/127\.0\.0\.1:8797\/v1\/missions\?status=proposed,queued,running,blocked,review/);
  assert.equal(req.init.headers.authorization, "Bearer FAKE");
  const ok = await fetchMissions({ api: "http://127.0.0.1:8797" }, { vars: { DESK_TOKEN: "FAKE" }, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{ id: "m1", title: "T", status: "running", extra: 1 }] }) }) });
  assert.deepEqual(ok, { code: 0, items: [{ id: "m1", title: "T", status: "running" }] });
  assert.equal((await fetchMissions({ api: "http://127.0.0.1:8797" }, { vars: { DESK_TOKEN: "FAKE" }, fetchImpl: async () => ({ ok: false }) })).code, 3);
  assert.equal((await fetchMissions({ api: "http://127.0.0.1:8797" }, { vars: { DESK_TOKEN: "FAKE" }, fetchImpl: async () => { throw new Error("down"); } })).code, 4);
  assert.equal((await fetchMissions({ api: "http://127.0.0.1:8797" }, { vars: {}, fetchImpl: async () => ({}) })).code, 5);
});

// ---- wiring ----
await t("dispatcher: guard.mjs carries the per-tool-call trigger (once per crossing, never a deny, no extra process)", async () => {
  const { evaluate } = await import("../../hooks/guard.mjs");
  const root = repo();
  const p = transcript(mk("g-"), [asst(usage(1, 0, 0, 390000))]);
  const payload = { tool_name: "Glob", tool_input: { pattern: "*" }, session_id: "sess-g-" + process.pid + Date.now(), cwd: root, transcript_path: p };
  const first = await evaluate(payload);
  assert.equal(first.deny, undefined);
  assert.ok(first.warns.some((w) => /Run \/session-end now \(chapter\)/.test(w)), first.warns.join("|"));
  assert.deepEqual((await evaluate(payload)).warns, [], "no re-fire on the next tool call");
  const small = { tool_name: "Bash", tool_input: { command: "ls" }, session_id: "sess-h-" + process.pid + Date.now(), cwd: root, transcript_path: join(root, "none.jsonl") };
  assert.deepEqual((await evaluate(small)).warns, []);
});
await t("hooks.json: NO per-tool-call chapter process (PostToolUse untouched); trigger only on UserPromptSubmit/SessionStart; checkpoint on PreCompact", () => {
  const h = JSON.parse(readFileSync(join(HOOKS, "hooks.json"), "utf8")).hooks;
  const cmds = (e) => (h[e] ?? []).flatMap((x) => x.hooks.map((y) => y.command));
  assert.equal(cmds("PostToolUse").some((c) => /chapter/.test(c)), false);
  assert.equal(cmds("PreToolUse").filter((c) => /guard\.mjs/.test(c)).length, 1, "still ONE dispatcher command");
  for (const e of ["UserPromptSubmit", "SessionStart"]) assert.ok(cmds(e).some((c) => /hooks\/chapter-trigger\.mjs/.test(c)), e);
  assert.equal(cmds("PreCompact").length, 1);
  assert.match(cmds("PreCompact")[0], /hooks\/precompact-checkpoint\.mjs/);
  assert.ok(h.PreCompact[0].hooks[0].timeout <= 20);
});
await t("missions: only a read-scope credential is used; a desk naming only a write credential drops the section", () => {
  const root = repo();
  mkdirSync(join(root, ".maplelens"));
  writeFileSync(join(root, ".maplelens", "desk.json"), JSON.stringify({ api: "http://127.0.0.1:8797", localWriteCredential: "Some-WRITE-TOKEN" }));
  const r = spawnMissions(root, root);
  assert.match(r.skip, /no read-scope credential/);
  assert.equal(r.items, undefined);
  const src = readFileSync(join(HERE, "..", "chapter", "checkpoint.mjs"), "utf8");
  assert.equal(/localWriteCredential\s*\)|\$\{desk\.localWriteCredential/.test(src), false, "the write credential is never passed to maple-secret");
});

for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n${n} chapter checks passed`);
