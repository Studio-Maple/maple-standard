#!/usr/bin/env node
// proactivity beta contract: Stop hook (postpone guard), reminder delivery hook, reminders CLI, board request shape.
// Real processes, real temp git repos. Plain node, exits non-zero on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectDeferrals, parseMarkers } from "../../hooks/proactivity.mjs";
import { boardRequest, postToBoard } from "../reminders/board.mjs";
import { parseDue } from "../reminders/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "..", "..", "hooks", "proactivity.mjs");
const DELIVER = join(HERE, "..", "..", "hooks", "reminder-delivery.mjs");
const CLI = join(HERE, "..", "reminders", "cli.mjs");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };

const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" });
function repo(config) {
  const root = mkdtempSync(join(tmpdir(), "pa-"));
  git(root, "init", "-q");
  if (config !== undefined) writeFileSync(join(root, "maple.config.json"), JSON.stringify(config));
  writeFileSync(join(root, "a.txt"), "x");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return root;
}
const CFG = (mode = "warn", extra = {}) => ({ project: { name: "x", slug: "x" }, proactivity: { mode, ...extra } });
const transcript = (root, text) => {
  const p = join(root, "transcript.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", message: { role: "user", content: "go" } }),
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }),
  ].join("\n") + "\n");
  return p;
};
const stop = (root, text, extra = {}) => ({ session_id: "s1", cwd: root, transcript_path: transcript(root, text), ...extra });
const hook = (input, raw) => spawnSync(process.execPath, [HOOK], { input: raw ?? JSON.stringify(input), encoding: "utf8", timeout: 20000 });
const jl = (p) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const events = (root) => jl(join(root, ".maple", "proactivity-events.jsonl"));
const reminders = (root) => jl(join(root, ".maple", "reminders.jsonl"));
const clean = (...r) => r.forEach((x) => rmSync(x, { recursive: true, force: true }));
const FUTURE = "2099-01-01 10:00";
const PAST = "2020-01-01 10:00";

// ---- detection (pure) ----
await t("detects English deferral phrases", () => {
  for (const s of ["I'll do that later.", "Let's leave it for the next session.", "A follow-up is needed.", "Fine for now.", "Let's wait on that.", "We should hold off.", "I postponed it.", "We deferred the rest.", "After the build we'll deploy it."]) {
    assert.ok(detectDeferrals(s).length > 0, s);
  }
});
await t("detects Hebrew deferral phrases", () => {
  for (const s of ["נעשה את זה בהמשך", "נחכה עם זה", "נטפל בזה אחר כך", "בפעם הבאה נסדר", "זה נדחה", "לא עכשיו"]) assert.ok(detectDeferrals(s).length > 0, s);
});
await t("negation, quotes and code are not deferrals", () => {
  for (const s of ["There is no follow-up needed.", "This is not later work.", "I won't defer anything.", "Nothing to postpone here.", "Say \"do it later\" and I will.", "The flag `later` is a field.", "```\nlater\n```", "Newer is better than later than", "זה לא נדחה"]) {
    assert.equal(detectDeferrals(s).length, 0, s);
  }
  assert.equal(detectDeferrals("The latest build, the translator and the delayed job.").length, 0);
});
await t("snippet is at most 120 chars", () => {
  const [h] = detectDeferrals("x ".repeat(200) + "later" + " y".repeat(200));
  assert.ok(h.snippet.length <= 120 && h.snippet.includes("later"));
});
await t("markers: gate tags, valid and invalid reminders; Jerusalem wall time", () => {
  const m = parseMarkers("[gate: prod-deploy] [gate: nonsense] [remind: 2026-12-10 09:00 | check X] [remind: nope | y] [remind: 2026-12-10T09:00:00Z | z]");
  assert.deepEqual(m.gates, ["prod-deploy"]);
  assert.equal(m.reminders.length, 2); assert.equal(m.invalid.length, 1);
  assert.equal(new Date(m.reminders[0].dueMs).toISOString(), "2026-12-10T07:00:00.000Z"); // Jerusalem winter = UTC+2
  assert.equal(new Date(parseDue("2026-07-01 12:00")).toISOString(), "2026-07-01T09:00:00.000Z"); // summer = UTC+3
  assert.equal(new Date(parseDue("2026-12-10")).toISOString(), "2026-12-10T07:00:00.000Z");
  assert.ok(Number.isNaN(parseDue("2026-13-40 10:00")));
});

// ---- Stop hook ----
await t("inert without proactivity key / config / git repo: no output, no files", () => {
  const a = repo({ project: { name: "x", slug: "x" } });
  const r = hook(stop(a, "Let's do it later."));
  assert.equal(r.status, 0); assert.equal(r.stdout, ""); assert.equal(existsSync(join(a, ".maple")), false);
  const b = repo(undefined);
  assert.equal(hook(stop(b, "later")).stdout, "");
  const plain = mkdtempSync(join(tmpdir(), "pa-nogit-"));
  const rr = hook({ cwd: plain, last_assistant_message: "later" });
  assert.equal(rr.status, 0); assert.equal(rr.stdout, "");
  clean(a, b, plain);
});
await t("warn mode: unmarked deferral -> systemMessage with the exact wording, event logged", () => {
  const root = repo(CFG());
  const r = hook(stop(root, "I will wire the retry logic later."));
  assert.equal(r.status, 0);
  const o = JSON.parse(r.stdout);
  assert.match(o.systemMessage, /^proactivity \(beta\): you postponed '.*later.*'\. Is there a way to do it now\? Do it, or name the gate \[gate: .*\] and add \[remind: <when> \| <what>\]\.$/);
  assert.equal(o.decision, undefined);
  const [e] = events(root);
  assert.deepEqual(Object.keys(e), ["ts", "sessionId", "verdict", "snippet", "mode", "firedBlock"]);
  assert.equal(e.verdict, "deferral-unmarked"); assert.equal(e.mode, "warn"); assert.equal(e.firedBlock, false); assert.equal(e.sessionId, "s1"); assert.ok(e.snippet.length <= 120);
  clean(root);
});
await t("block mode blocks once; stop_hook_active downgrades to a warning", () => {
  const root = repo(CFG("block"));
  const a = JSON.parse(hook(stop(root, "Let's do it for now.")).stdout);
  assert.equal(a.decision, "block"); assert.match(a.reason, /you postponed/);
  const b = JSON.parse(hook(stop(root, "Let's do it for now.", { stop_hook_active: true })).stdout);
  assert.equal(b.decision, undefined); assert.match(b.systemMessage, /you postponed/);
  assert.deepEqual(events(root).map((e) => e.firedBlock), [true, false]);
  clean(root);
});
await t("a gate tag exempts the deferral (ok, no output)", () => {
  const root = repo(CFG("block"));
  const r = hook(stop(root, "Deploy later. [gate: prod-deploy]"));
  assert.equal(r.stdout, "");
  assert.equal(events(root)[0].verdict, "ok");
  assert.deepEqual(reminders(root), []);
  clean(root);
});
await t("no deferral -> ok event, no output", () => {
  const root = repo(CFG());
  assert.equal(hook(stop(root, "All done, nothing left.")).stdout, "");
  assert.equal(events(root)[0].verdict, "ok");
  clean(root);
});
await t("remind marker exempts, creates a reminder, dedupes the identical what+due", () => {
  const root = repo(CFG("block"));
  const msg = `Rest later. [remind: ${FUTURE} | finish the retry logic]`;
  assert.equal(hook(stop(root, msg)).stdout, "");
  hook(stop(root, msg));
  const rs = reminders(root);
  assert.equal(rs.length, 1);
  assert.deepEqual(Object.keys(rs[0]).sort(), ["cwd", "due", "id", "sessionId", "status", "ts", "what"]);
  assert.equal(rs[0].status, "open"); assert.equal(rs[0].what, "finish the retry logic"); assert.equal(rs[0].sessionId, "s1"); assert.equal(rs[0].cwd, root);
  assert.equal(rs[0].due, "2099-01-01T08:00:00.000Z");
  assert.deepEqual(events(root).map((e) => e.verdict), ["reminder-created", "reminder-created"]);
  hook(stop(root, `x [remind: ${FUTURE} | another thing]`));
  assert.equal(reminders(root).length, 2);
  clean(root);
});
await t("invalid remind marker does not exempt", () => {
  const root = repo(CFG());
  const o = JSON.parse(hook(stop(root, "Later. [remind: soonish | x]")).stdout);
  assert.match(o.systemMessage, /you postponed/);
  assert.deepEqual(reminders(root), []);
  clean(root);
});
await t("worktrees share the main checkout's reminders and events (git common dir)", () => {
  const root = repo(CFG());
  const wt = join(root, ".worktrees", "w1");
  git(root, "worktree", "add", "-q", wt, "-b", "agent/w1");
  hook(stop(wt, `Later [remind: ${FUTURE} | from worktree]`, { cwd: wt }));
  assert.equal(reminders(root).length, 1);
  assert.equal(existsSync(join(wt, ".maple")), false);
  assert.equal(events(root).length, 1);
  clean(root);
});
await t("configured reminders/events paths are honored", () => {
  const root = repo(CFG("warn", { reminders: "state/r.jsonl", events: "state/e.jsonl" }));
  hook(stop(root, `x [remind: ${FUTURE} | p]`));
  assert.equal(jl(join(root, "state", "r.jsonl")).length, 1); assert.equal(jl(join(root, "state", "e.jsonl")).length, 1);
  clean(root);
});
await t("fail open: malformed transcript, bad stdin, falls back to last_assistant_message", () => {
  const root = repo(CFG());
  writeFileSync(join(root, "bad.jsonl"), "{{{ not json\n\u0000\u0000");
  const r1 = hook({ session_id: "s", cwd: root, transcript_path: join(root, "bad.jsonl") });
  assert.equal(r1.status, 0); assert.equal(r1.stdout, "");
  assert.equal(hook(null, "not json at all").status, 0);
  assert.equal(hook({ cwd: root, transcript_path: join(root, "missing.jsonl") }).status, 0);
  const r2 = hook({ session_id: "s", cwd: root, transcript_path: join(root, "bad.jsonl"), last_assistant_message: "Do it next session." });
  assert.match(JSON.parse(r2.stdout).systemMessage, /next session/);
  writeFileSync(join(root, "maple.config.json"), "{ broken");
  assert.equal(hook(stop(root, "later")).stdout, "");
  clean(root);
});

// ---- delivery hook ----
const deliver = (root, event = "UserPromptSubmit") => spawnSync(process.execPath, [DELIVER], { input: JSON.stringify({ cwd: root, hook_event_name: event, session_id: "s2" }), encoding: "utf8", timeout: 20000 });
await t("delivery: inert without proactivity; nothing due -> silent", () => {
  const a = repo({ project: { name: "x", slug: "x" } });
  assert.equal(deliver(a).stdout, "");
  const b = repo(CFG());
  hook(stop(b, `x [remind: ${FUTURE} | not yet]`));
  assert.equal(deliver(b).stdout, ""); assert.equal(reminders(b)[0].deliveredAt, undefined);
  clean(a, b);
});
await t("delivery: a due reminder is injected as additionalContext for both events and stamped deliveredAt", () => {
  const root = repo(CFG());
  hook(stop(root, `x [remind: ${PAST} | rotate the key]`));
  const o = JSON.parse(deliver(root, "SessionStart").stdout);
  assert.equal(o.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(o.hookSpecificOutput.additionalContext, /^Due reminder\(s\):\n- rotate the key \(from session s1, due 2020-01-01 10:00 Asia\/Jerusalem, id r-[0-9a-f]{8}\)\nAct on it now or re-schedule with a new \[remind: /);
  assert.ok(!Number.isNaN(Date.parse(reminders(root)[0].deliveredAt)));
  clean(root);
});
await t("delivery: re-delivered at most every 2 hours", () => {
  const root = repo(CFG());
  hook(stop(root, `x [remind: ${PAST} | throttle me]`));
  assert.notEqual(deliver(root).stdout, "");
  assert.equal(deliver(root).stdout, "", "second delivery within 2h is suppressed");
  const p = join(root, ".maple", "reminders.jsonl");
  const rows = jl(p); rows[0].deliveredAt = new Date(Date.now() - 119 * 60000).toISOString();
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(deliver(root).stdout, "", "119 minutes: still throttled");
  rows[0].deliveredAt = new Date(Date.now() - 121 * 60000).toISOString();
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.notEqual(deliver(root).stdout, "", "121 minutes: delivered again");
  clean(root);
});

// ---- CLI ----
const cli = (root, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: "utf8" });
await t("cli: list, done, snooze (and snooze clears the throttle), usage and not-found exit codes", () => {
  const root = repo(CFG());
  hook(stop(root, `x [remind: ${PAST} | one] [remind: ${PAST} | two]`));
  const [a, b] = reminders(root);
  assert.match(cli(root, "list").stdout, /one/);
  assert.equal(cli(root, "done", a.id).status, 0);
  assert.equal(reminders(root)[0].status, "done"); assert.ok(reminders(root)[0].doneAt);
  assert.doesNotMatch(cli(root, "list").stdout, /one/);
  assert.match(cli(root, "list", "--all").stdout, /one/);
  deliver(root);
  assert.ok(reminders(root)[1].deliveredAt);
  const s = cli(root, "snooze", b.id, FUTURE);
  assert.equal(s.status, 0);
  const sn = reminders(root)[1];
  assert.equal(sn.due, "2099-01-01T08:00:00.000Z"); assert.equal(sn.status, "open"); assert.equal(sn.deliveredAt, undefined);
  assert.equal(deliver(root).stdout, "", "snoozed into the future: not delivered");
  assert.equal(cli(root, "done", "r-ffffffff").status, 1);
  assert.equal(cli(root, "snooze", b.id, "garbage").status, 2);
  assert.equal(cli(root, "bogus").status, 2);
  assert.equal(cli(root, "done", b.id.slice(0, 5)).status, 0, "unique id prefix works");
  clean(root);
});

// ---- board hook-out ----
await t("board: request shape, token only from env, skipped silently otherwise", async () => {
  const r = { id: "r-1", what: "w", due: "2099-01-01T00:00:00.000Z", sessionId: "s", cwd: "/c" };
  assert.equal(boardRequest(r, { url: "https://lens.test" }, {}), null, "no token env -> skipped");
  assert.equal(boardRequest(r, { url: "ftp://x" }, { MAPLELENS_WRITE_TOKEN: "t" }), null);
  assert.equal(boardRequest(r, { url: "http://example.com" }, { MAPLELENS_WRITE_TOKEN: "t" }), null, "plain http only on localhost");
  const q = boardRequest(r, { url: "https://lens.test/" }, { MAPLELENS_WRITE_TOKEN: "tok" });
  assert.equal(q.url, "https://lens.test/v1/missions");
  assert.equal(q.init.method, "POST"); assert.equal(q.init.headers.authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(q.init.body), { title: "w", due: r.due, source: "maple-standard/proactivity", reminderId: "r-1", sessionId: "s", cwd: "/c" });
  let seen = null;
  assert.equal(await postToBoard(r, { url: "https://lens.test" }, { env: { MAPLELENS_WRITE_TOKEN: "tok" }, fetchImpl: async (u) => { seen = u; return { ok: true }; } }), true);
  assert.equal(seen, "https://lens.test/v1/missions");
  assert.equal(await postToBoard(r, { url: "https://lens.test" }, { env: { MAPLELENS_WRITE_TOKEN: "tok" }, fetchImpl: async () => { throw new Error("down"); } }), false, "fetch failure fails open");
  assert.equal(await postToBoard(r, { url: "https://lens.test" }, { env: {}, fetchImpl: async () => { throw new Error("must not be called"); } }), false);
});

console.log(`\n${n} proactivity checks passed`);
