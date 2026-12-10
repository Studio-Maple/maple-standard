#!/usr/bin/env node
// Tests for owner approvals by a Telegram button (plugin/scripts/approvals/, docs/telegram-approvals.md): request
// validation and files, the approver process against a fake Telegram (an injected fetch; the real API is never
// called), pairing, and that a tap produces a record the prod-migration guard accepts for exactly what was shown.
// (The hook allow / deny matrix lives in fixtures/telegram-approvals.json.)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const AP = join(HERE, "..", "approvals");
const load = (...p) => import(pathToFileURL(join(...p)).href);
const lib = await load(AP, "lib.mjs");
const req = await load(AP, "request.mjs");
const botMod = await load(AP, "bot.mjs");
const pairMod = await load(AP, "pair.mjs");
const ma = await load(HERE, "..", "predeploy", "migration-approval.mjs");
const { evaluate } = await load(HERE, "..", "..", "hooks", "guard.mjs");

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const TOKEN = ["1234567890", "A".repeat(20) + "b".repeat(15)].join(":"); // synthetic, assembled at runtime
const REF = "prodref0000000000000";
const V1 = "20261004120000";
const V2 = "20261004130000";
const OWNER = { id: 111, label: "owner", chatId: 111, addedAt: "2026-12-10T00:00:00.000Z" };
const SECOND = { id: 222, label: "second-approver", chatId: 222, addedAt: "2026-12-10T00:00:00.000Z" };

const roots = [];
/** A temp git repo shaped like a consuming project whose linked Supabase project is production. */
function project({ approvers = [OWNER, SECOND] } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tga-")));
  roots.push(root);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  writeFileSync(join(root, "maple.config.json"), JSON.stringify({ project: { name: "t", slug: "t" }, supabase: { devProjectRefs: [], prodProjectRefs: [REF, "otherprod00000000000"] } }));
  mkdirSync(join(root, "supabase", "migrations"), { recursive: true });
  mkdirSync(join(root, "supabase", ".temp"), { recursive: true });
  writeFileSync(join(root, "supabase", "config.toml"), "");
  writeFileSync(join(root, "supabase", "migrations", `${V1}_a.sql`), "--");
  writeFileSync(join(root, "supabase", ".temp", "project-ref"), REF);
  const common = ma.gitCommonDir(root);
  if (approvers.length) lib.writeApprovers(common, approvers);
  return { root, common };
}

/** A fake Telegram Bot API behind `fetch`. Records every call; `push()` queues an update for getUpdates. */
function fakeTelegram() {
  const calls = [];
  const queue = [];
  const fail = new Set();
  let messageId = 100;
  let updateId = 1;
  const fetch = async (url, init) => {
    const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/([A-Za-z]+)$/.exec(String(url));
    assert.ok(m, "the client only ever calls https://api.telegram.org");
    assert.equal(m[1], TOKEN);
    const method = m[2];
    const body = JSON.parse(init.body);
    const call = { method, body };
    calls.push(call);
    if (fail.has(method)) throw Object.assign(new TypeError(`fetch failed for ${url}`), { cause: { code: "ECONNRESET" } });
    if (fail.has(`${method}:api`)) return { json: async () => ({ ok: false, error_code: 401, description: `Unauthorized for bot${TOKEN}` }) };
    if (fail.has(`${method}:409`)) return { json: async () => ({ ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" }) };
    let result = true;
    if (method === "getMe") result = { id: 1, username: "approval_test_bot" };
    if (method === "sendMessage") result = { message_id: messageId++ };
    if (method === "getUpdates") {
      if (body.offset >= 0) while (queue.length && queue[0].update_id < body.offset) queue.shift();
      result = body.offset < 0 ? queue.slice(-1) : [...queue];
    }
    call.result = result;
    return { json: async () => ({ ok: true, result }) };
  };
  return {
    calls, fail, fetch,
    push: (u) => { queue.push({ update_id: updateId++, ...u }); },
    sent: (chatId) => calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === chatId),
    of: (method) => calls.filter((c) => c.method === method),
  };
}

function harness(opts = {}) {
  const p = project(opts);
  const tg = fakeTelegram();
  const said = [];
  let clock = Date.now();
  const client = lib.telegramClient({ token: TOKEN, fetch: tg.fetch });
  const bot = botMod.createBot({ commonDir: p.common, client, approvers: lib.readApprovers(p.common), now: () => clock, say: (s) => said.push(s), pollSeconds: 0 });
  const tap = (approver, sentCall, { data, messageId, chatId, text } = {}) => tg.push({
    callback_query: {
      id: `cq${tg.calls.length}`, from: { id: approver.id }, data: data ?? sentCall.body.reply_markup.inline_keyboard[0][0].callback_data,
      message: { message_id: messageId ?? sentCall.result.message_id, chat: { id: chatId ?? approver.chatId }, text: text ?? sentCall.body.text },
    },
  });
  return {
    ...p, tg, said, bot, client, tap,
    advance: (ms) => { clock += ms; },
    now: () => clock,
    request: (input = {}) => req.createRequest(p.common, { projectRef: REF, versions: [V1], ...input }, { now: clock }),
    file: (id) => lib.readJson(lib.requestPath(p.common, id)),
    approval: () => ma.readApproval(p.common, clock),
    hasApproval: () => existsSync(ma.approvalPath(p.common)),
    log: () => (existsSync(lib.logPath(p.common)) ? readFileSync(lib.logPath(p.common), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
  };
}
const approveData = (call) => call.body.reply_markup.inline_keyboard[0][0].callback_data;
const rejectData = (call) => call.body.reply_markup.inline_keyboard[0][1].callback_data;
const push = (root, command) => evaluate({ tool_name: "Bash", cwd: root.replace(/\\/g, "/"), tool_input: { command } });

try {
  // ------------------------------------------------------------------------------------------ requests

  await t("validateContent normalises versions and fills the defaults", () => {
    const c = lib.validateContent({ projectRef: REF, versions: [V2, V1, V2] });
    assert.deepEqual(c, { kind: "prod-migration", projectRef: REF, versions: [V1, V2], ttlMinutes: 30, note: "", requestedBy: "an agent" });
  });
  for (const [name, input] of [
    ["another kind", { kind: "exception", projectRef: REF, versions: [V1] }],
    ["no project ref", { versions: [V1] }],
    ["a project ref with a space", { projectRef: "prod ref 000", versions: [V1] }],
    ["no versions", { projectRef: REF, versions: [] }],
    ["a short version", { projectRef: REF, versions: ["2026"] }],
    ["a version with a suffix", { projectRef: REF, versions: [`${V1}_x`] }],
    ["more than 50 versions", { projectRef: REF, versions: Array.from({ length: 51 }, (_, k) => String(20261004120000 + k)) }],
    ["ttl 0", { projectRef: REF, versions: [V1], ttlMinutes: 0 }],
    ["ttl over the terminal approval's maximum", { projectRef: REF, versions: [V1], ttlMinutes: 241 }],
    ["a fractional ttl", { projectRef: REF, versions: [V1], ttlMinutes: 1.5 }],
    ["a 201 character note", { projectRef: REF, versions: [V1], note: "x".repeat(201) }],
    ["a note with a line break", { projectRef: REF, versions: [V1], note: "ok\nProject ref: other" }],
    ["a note with a bidi override", { projectRef: REF, versions: [V1], note: "ok ‮ reversed" }],
    ["an 81 character requester", { projectRef: REF, versions: [V1], requestedBy: "x".repeat(81) }],
    ["a requester with a line break", { projectRef: REF, versions: [V1], requestedBy: "a\r\nb" }],
  ]) await t(`validateContent rejects ${name}`, () => assert.throws(() => lib.validateContent(input)));

  await t("note and requester: any run of Unicode spaces becomes one space", () => {
    const c = lib.validateContent({ projectRef: REF, versions: [V1], note: "  ship   the　 table  ", requestedBy: "release  agent" });
    assert.equal(c.note, "ship the table");
    assert.equal(c.requestedBy, "release agent");
    assert.equal(lib.validateContent({ projectRef: REF, versions: [V1], note: `${"x".repeat(200)}${" ".repeat(40)}` }).note.length, 200);
  });

  await t("request writes a pending request file and nothing else", () => {
    const p = project();
    const r = req.createRequest(p.common, { projectRef: REF, versions: [V2, V1], ttlMinutes: 45, note: "ship the invoices table", requestedBy: "release agent" });
    assert.match(r.id, /^[0-9a-f]{12}$/);
    assert.deepEqual(Object.keys(r).sort(), ["createdAt", "expiresAt", "id", "kind", "note", "projectRef", "requestedBy", "status", "ttlMinutes", "versions"]);
    assert.equal(r.status, "pending");
    assert.equal(Date.parse(r.expiresAt) - Date.parse(r.createdAt), 30 * 60_000);
    assert.deepEqual(lib.readJson(lib.requestPath(p.common, r.id)), r);
    assert.equal(existsSync(ma.approvalPath(p.common)), false);
    assert.equal(lib.validateRequest(r, { id: r.id }).ok, true);
  });

  await t("request CLI prints the id, says when nobody will see it, and reports status", () => {
    const p = project({ approvers: [] });
    const out = [];
    const io = { cwd: p.root, out: (s) => out.push(s), err: (s) => out.push(`ERR ${s}`) };
    assert.equal(req.main(["request", "--project-ref", REF, "--versions", `${V1},${V2}`, "--note=two files"], io), 0);
    const id = /request ([0-9a-f]{12}): waiting for a tap in Telegram/.exec(out[0])?.[1];
    assert.ok(id);
    assert.match(out.join("\n"), /no approver is paired.*approve-prod-migration\.mjs/);
    assert.deepEqual(lib.readJson(lib.requestPath(p.common, id)).versions, [V1, V2]);

    lib.writeApprovers(p.common, [OWNER]);
    out.length = 0;
    assert.equal(req.main(["request", "--project-ref", REF, "--versions", V1], io), 0);
    assert.match(out.join("\n"), /approver process is not running.*approve-prod-migration\.mjs/);

    lib.writeJson(lib.heartbeatPath(p.common), { pid: 1, at: new Date().toISOString() });
    out.length = 0;
    assert.equal(req.main(["request", "--project-ref", REF, "--versions", V1], io), 0);
    assert.doesNotMatch(out.join("\n"), /NOTE/);
    lib.writeJson(lib.heartbeatPath(p.common), { pid: 1, at: new Date(Date.now() - 91_000).toISOString() });
    assert.equal(lib.heartbeat(p.common).fresh, false);

    out.length = 0;
    assert.equal(req.main(["status", id], io), 0);
    assert.match(out[0], /^pending \(not posted yet\)/);
    assert.equal(req.main(["status", id], { ...io, now: Date.now() + 31 * 60_000 }), 0);
    assert.match(out[1], /^expired/);
    assert.equal(req.main(["status", "000000000000"], io), 2);
    assert.equal(req.main(["status", "../../x"], io), 2);
    assert.equal(req.main(["request", "--project-ref", REF, "--versions", "nope"], io), 2);
    assert.equal(req.main(["request", "--project-ref", REF, "--versions", V1, "--yes"], io), 2);
    assert.equal(req.main(["approve", id], io), 2);
    assert.equal(existsSync(ma.approvalPath(p.common)), false);
  });

  await t("the message shows the ref, every version, the TTL, the requester, the id and the request's own expiry", () => {
    const r = lib.buildRequest({ projectRef: REF, versions: [V2, V1], ttlMinutes: 45, note: "two files", requestedBy: "release agent" }, { id: "0123456789ab", now: Date.parse("2026-12-10T10:00:00Z") });
    assert.equal(lib.renderRequest(r), [
      "Approval request: production migration",
      `Project ref: ${REF}`,
      "Versions (2):",
      `  ${V1}`,
      `  ${V2}`,
      "Approve = these versions may be pushed AND repaired (migration repair) on this project until the approval expires, 45 minutes after the tap.",
      "Requested by: release agent (as written by the requester)",
      "Request id: 0123456789ab",
      "This request expires: 2026-12-10T10:30:00.000Z (30 minutes after it was made)",
      "Note from the requester (unverified): two files",
    ].join("\n"));
  });

  // ------------------------------------------------------------------------------------------ telegram client

  await t("sendMessage never sets parse_mode and passes agent text verbatim; buttons carry <id>:<a|r>:<nonce>", async () => {
    const h = harness();
    const note = '<b>bold</b> [x](tg://user?id=1) *md* _u_ `c` {"inline_keyboard":[[{"text":"Approve"}]]}';
    const r = h.request({ note });
    assert.equal(await h.bot.tick(), true);
    const sent = h.tg.of("sendMessage");
    assert.equal(sent.length, 2);
    for (const c of sent) {
      assert.deepEqual(Object.keys(c.body).sort(), ["chat_id", "reply_markup", "text"]);
      assert.ok(c.body.text.endsWith(`Note from the requester (unverified): ${note}`));
      assert.equal(c.body.reply_markup.inline_keyboard.length, 1);
      assert.deepEqual(c.body.reply_markup.inline_keyboard[0].map((b) => b.text), ["Approve", "Reject"]);
      assert.match(approveData(c), new RegExp(`^${r.id}:a:[0-9a-f]{32}$`));
      assert.match(rejectData(c), new RegExp(`^${r.id}:r:[0-9a-f]{32}$`));
    }
    for (const c of h.tg.calls) assert.equal(JSON.stringify(c.body).includes("parse_mode"), false);
  });

  await t("the token never appears in a thrown error, a log line or a file", async () => {
    const h = harness();
    h.tg.fail.add("sendMessage");
    await assert.rejects(h.client.sendMessage(1, "x"), (e) => !e.message.includes(TOKEN) && /telegram sendMessage failed/.test(e.message) && /\[token\]/.test(e.message));
    h.tg.fail.add("getMe:api");
    await assert.rejects(h.client.getMe(), (e) => !e.message.includes(TOKEN) && /refused: 401/.test(e.message));
    h.tg.fail.add("getUpdates");
    h.request();
    assert.equal(await h.bot.tick(), false);
    h.tg.fail.clear();
    assert.equal(await h.bot.tick(), true);
    h.tap(OWNER, h.tg.sent(111)[1]);
    await h.bot.tick();
    assert.ok(h.said.some((s) => /send to owner failed/.test(s)) && h.said.some((s) => /^poll: telegram getUpdates failed/.test(s)));
    const everything = [h.said.join("\n"), readFileSync(lib.logPath(h.common), "utf8"), JSON.stringify(h.file(h.log()[0].requestId)), readFileSync(lib.heartbeatPath(h.common), "utf8"), readFileSync(ma.approvalPath(h.common), "utf8")].join("\n");
    assert.equal(everything.includes(TOKEN), false);
    assert.equal(lib.redactToken(`x https://api.telegram.org/bot${TOKEN}/getMe y ${encodeURIComponent(TOKEN)}`, TOKEN).includes("AAAA"), false);
    assert.throws(() => lib.telegramClient({ token: "not-a-token", fetch: h.tg.fetch }), (e) => !e.message.includes("not-a-token"));
  });

  await t("takeToken reads the token once and removes it from the environment", () => {
    const env = { MAPLE_APPROVAL_BOT_TOKEN: TOKEN };
    assert.equal(lib.takeToken(env).token, TOKEN);
    assert.equal("MAPLE_APPROVAL_BOT_TOKEN" in env, false);
    assert.match(lib.takeToken(env).error, /not set/);
    const bad = lib.takeToken({ MAPLE_APPROVAL_BOT_TOKEN: "hunter2" });
    assert.match(bad.error, /does not look like/);
    assert.equal(bad.error.includes("hunter2"), false);
  });

  // ------------------------------------------------------------------------------------------ approver process

  await t("the bot posts a pending request to every approver and marks it posted (no nonce on disk)", async () => {
    const h = harness();
    const r = h.request();
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.tg.sent(111).length, 1);
    assert.equal(h.tg.sent(222).length, 1);
    assert.equal(h.tg.sent(111)[0].body.text, lib.renderRequest(r));
    const f = h.file(r.id);
    assert.equal(f.status, "posted");
    assert.deepEqual(f.postedTo, ["owner", "second-approver"]);
    const nonce = approveData(h.tg.sent(111)[0]).split(":")[2];
    assert.equal(JSON.stringify(f).includes(nonce), false);
    assert.equal(lib.heartbeat(h.common).fresh, true);
    await h.bot.tick();
    assert.equal(h.tg.of("sendMessage").length, 2, "a posted request is not posted twice");
    assert.deepEqual(h.log().map((l) => l.action), ["posted"]);
    assert.equal(h.hasApproval(), false);
  });

  await t("approve by a listed id writes a record the validator and the guard accept, for exactly that ref and those versions", async () => {
    const h = harness();
    const r = h.request({ ttlMinutes: 45 });
    await h.bot.tick();
    assert.match((await push(h.root, "supabase db push")).deny, /no owner approval/);
    assert.match((await push(h.root, "supabase db push")).deny, /Or ask for a tap in Telegram[\s\S]*request\.mjs" request --project-ref prodref0000000000000 --versions <version,version,\.\.\.>/);
    h.tap(SECOND, h.tg.sent(222)[0]);
    assert.equal(await h.bot.tick(), true);

    const raw = JSON.parse(readFileSync(ma.approvalPath(h.common), "utf8"));
    assert.deepEqual(Object.keys(raw).sort(), ["expiresAt", "issuedAt", "issuedBy", "projectRef", "versions"]);
    assert.equal(raw.issuedBy, "telegram:second-approver");
    assert.equal(raw.projectRef, REF);
    assert.deepEqual(raw.versions, [V1]);
    assert.equal(Date.parse(raw.expiresAt) - Date.parse(raw.issuedAt), 45 * 60_000);
    assert.equal(ma.validateApproval(raw).ok, true);

    assert.equal((await push(h.root, "supabase db push")).deny, undefined);
    assert.match((await push(h.root, "supabase db push --project-ref otherprod00000000000")).deny, /approval is for/);
    assert.match((await push(h.root, `supabase migration repair --status applied ${V2}`)).deny, /not approved/);
    writeFileSync(join(h.root, "supabase", "migrations", `${V2}_b.sql`), "--");
    assert.match((await push(h.root, "supabase db push")).deny, /has not approved: 20261004130000/);
    assert.match((await push(h.root, "supabase db push")).deny, /request\.mjs" request --project-ref prodref0000000000000 --versions 20261004120000,20261004130000/);

    const f = h.file(r.id);
    assert.equal(f.status, "approved");
    assert.equal(f.by, "second-approver");
    assert.equal(f.approvalExpiresAt, raw.expiresAt);
    const last = h.log().at(-1);
    assert.deepEqual({ ...last, at: "" }, { at: "", requestId: r.id, action: "approved", byId: 222, byLabel: "second-approver", projectRef: REF, versions: [V1], expiresAt: raw.expiresAt });
    const edits = h.tg.of("editMessageText");
    assert.deepEqual(edits.map((e) => e.body.chat_id).sort(), [111, 222]);
    for (const e of edits) {
      assert.match(e.body.text, new RegExp(`Approved by second-approver at \\S+, valid until ${raw.expiresAt.replace(/\./g, "\\.")}\\.$`));
      assert.deepEqual(e.body.reply_markup, { inline_keyboard: [] });
      assert.equal("parse_mode" in e.body, false);
    }
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Approved.");
    const out = [];
    req.main(["status", r.id], { cwd: h.root, out: (s) => out.push(s), err: (s) => out.push(s) });
    assert.match(out[0], /^approved by second-approver at /);
  });

  await t("validateApproval accepts telegram:<label> and nothing else new", () => {
    const base = ma.buildApproval({ projectRef: REF, versions: [V1] });
    assert.equal(base.issuedBy, "owner-cli");
    for (const ok of ["owner-cli", "telegram:owner", "telegram:second-approver", `telegram:${"a".repeat(32)}`]) assert.equal(ma.validateApproval({ ...base, issuedBy: ok }).ok, true, ok);
    for (const bad of ["telegram:", "telegram:Owner", "telegram:a b", `telegram:${"a".repeat(33)}`, "telegram:owner\n", "Telegram:owner", "telegram", "agent", "owner-cli ", "", null, undefined, 1, ["owner-cli"]]) {
      assert.equal(ma.validateApproval({ ...base, issuedBy: bad }).ok, false, JSON.stringify(bad));
    }
    assert.throws(() => ma.buildApproval({ projectRef: REF, versions: [V1], issuedBy: "agent" }));
  });

  await t("reject writes no approval and closes the request", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    h.tap(OWNER, h.tg.sent(111)[0], { data: rejectData(h.tg.sent(111)[0]) });
    await h.bot.tick();
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file(r.id).status, "rejected");
    assert.equal(h.log().at(-1).action, "rejected");
    assert.equal(h.tg.of("editMessageText").length, 2);
    assert.match(h.tg.of("editMessageText")[0].body.text, /REJECTED by owner at \S+\. No approval was written\.$/);
    h.tap(OWNER, h.tg.sent(111)[0]); // Approve on the same request afterwards
    await h.bot.tick();
    assert.equal(h.hasApproval(), false);
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Already decided: rejected.");
  });

  await t("a tap from an unknown Telegram id writes nothing, is answered and is logged", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    h.tap({ id: 999, chatId: 111 }, h.tg.sent(111)[0]);
    await h.bot.tick();
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file(r.id).status, "posted");
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "You are not an approver for this project.");
    assert.equal(h.tg.of("editMessageText").length, 0);
    const last = h.log().at(-1);
    assert.equal(last.action, "unknown-user");
    assert.equal(last.byId, 999);
    assert.equal(last.requestId, r.id);
    h.tap(OWNER, h.tg.sent(111)[0]); // the request is still open for a real approver
    await h.bot.tick();
    assert.equal(h.approval().ok, true);
  });

  await t("a wrong nonce, a foreign message id and a malformed button write nothing", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    const mine = h.tg.sent(111)[0];
    h.tap(OWNER, mine, { data: `${r.id}:a:${"0".repeat(32)}` });
    h.tap(OWNER, mine, { messageId: h.tg.sent(222)[0].result.message_id }); // the second approver's copy, pressed "by" the owner
    h.tap(OWNER, mine, { messageId: 987654 });
    h.tap(OWNER, mine, { chatId: 222 });
    h.tap(OWNER, mine, { data: `${r.id}:a` });
    h.tap(OWNER, mine, { data: `${r.id}:x:${approveData(mine).split(":")[2]}` });
    h.tap(OWNER, mine, { data: "" });
    h.tap(OWNER, mine, { text: mine.body.text.replace(V1, V2) }); // right button, but not on the text this process sent
    h.tg.push({ callback_query: { id: "notext", from: { id: 111 }, data: approveData(mine), message: { message_id: mine.result.message_id, chat: { id: 111 } } } });
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file(r.id).status, "posted");
    assert.equal(h.tg.of("answerCallbackQuery").length, 9);
    assert.ok(h.tg.of("answerCallbackQuery").every((c) => c.body.text === "This button is not valid."));
    assert.equal(h.log().filter((l) => l.action === "bad-callback").length, 9);
  });

  await t("a 409 from getUpdates (another reader on the token) warns loudly, expires open requests and keeps running", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    h.tg.fail.add("getUpdates:409");
    assert.equal(await h.bot.tick(), false);
    assert.ok(h.said.some((s) => /^WARNING: ANOTHER PROCESS IS READING THIS BOT'S UPDATES/.test(s)));
    assert.equal(h.file(r.id).status, "expired");
    assert.match(h.file(r.id).reason, /another process/);
    assert.equal(h.tg.of("editMessageText").length, 2);
    assert.match(h.tg.of("editMessageText")[0].body.text, /EXPIRED: .*another reader on this bot.*No approval was written/);
    assert.equal(h.bot.open.size, 0);
    assert.equal(await h.bot.tick(), false, "still running, still warning");
    h.tg.fail.clear();
    h.tap(OWNER, h.tg.sent(111)[0]);
    const r2 = h.request();
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Already decided: expired.");
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file(r2.id).status, "posted", "a new request is posted once the conflict is gone");
  });

  await t("when handling a tap throws, the phone is answered 'Failed, tap again.' and a second tap works", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    mkdirSync(ma.approvalPath(h.common), { recursive: true }); // the approval file cannot be written: a folder sits in its place
    h.tap(OWNER, h.tg.sent(111)[0]);
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Failed, tap again.");
    assert.equal(h.file(r.id).status, "posted");
    assert.equal(h.approval().ok, false);
    rmSync(ma.approvalPath(h.common), { recursive: true });
    h.tap(OWNER, h.tg.sent(111)[0]);
    await h.bot.tick();
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Approved.");
    assert.equal(h.approval().ok, true);
    h.tg.fail.add("answerCallbackQuery"); // and a failing answer never takes the loop down
    h.tg.push({ callback_query: { id: "boom", from: { id: 111 }, data: null, message: null } });
    assert.equal(await h.bot.tick(), true);
  });

  await t("a tap on a request from an earlier run says what the request file records", async () => {
    const h = harness();
    const approved = h.request();
    const rejected = h.request();
    await h.bot.tick();
    const sentOf = (id) => h.tg.sent(111).find((c) => c.body.text.includes(`Request id: ${id}`));
    h.tap(OWNER, sentOf(approved.id));
    h.tap(OWNER, sentOf(rejected.id), { data: rejectData(sentOf(rejected.id)) });
    await h.bot.tick();
    rmSync(ma.approvalPath(h.common));
    // a new run of the approver process: nothing in memory
    const again = botMod.createBot({ commonDir: h.common, client: h.client, approvers: lib.readApprovers(h.common), now: h.now, say: () => {}, pollSeconds: 0 });
    h.tap(OWNER, sentOf(approved.id));
    h.tap(OWNER, sentOf(rejected.id));
    h.tg.push({ callback_query: { id: "gone", from: { id: 111 }, data: `999999999999:a:${"0".repeat(32)}`, message: { message_id: 7, chat: { id: 111 } } } });
    assert.equal(await again.tick(), true);
    assert.deepEqual(h.tg.of("answerCallbackQuery").slice(-3).map((c) => c.body.text), ["This request was already approved.", "This request was already rejected.", "This request is no longer valid. Ask for a new one."]);
    assert.deepEqual(h.tg.of("editMessageText").slice(-3).map((c) => c.body.text), [
      `Request ${approved.id} was already approved. This tap changed nothing.`,
      `Request ${rejected.id} was already rejected. This tap changed nothing.`,
      "Request 999999999999 is no longer valid. No approval was written.",
    ]);
    assert.equal(h.hasApproval(), false, "a stale tap never writes an approval, whatever the file says");
  });

  await t("a replayed approve callback does not write a second approval", async () => {
    const h = harness();
    h.request();
    await h.bot.tick();
    h.tap(OWNER, h.tg.sent(111)[0]);
    await h.bot.tick();
    assert.equal(h.approval().ok, true);
    rmSync(ma.approvalPath(h.common));
    h.tap(OWNER, h.tg.sent(111)[0]);
    h.tap(SECOND, h.tg.sent(222)[0]);
    await h.bot.tick();
    assert.equal(h.hasApproval(), false);
    assert.deepEqual(h.tg.of("answerCallbackQuery").slice(-2).map((c) => c.body.text), ["Already decided: approved.", "Already decided: approved."]);
    assert.equal(h.log().filter((l) => l.action === "approved").length, 1);
  });

  await t("an expired request is marked expired and a late tap writes nothing", async () => {
    const h = harness();
    const r = h.request();
    await h.bot.tick();
    h.advance(30 * 60_000 + 1);
    h.tap(OWNER, h.tg.sent(111)[0]);
    await h.bot.tick();
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file(r.id).status, "expired");
    assert.equal(h.tg.of("editMessageText").length, 2);
    assert.match(h.tg.of("editMessageText")[0].body.text, /EXPIRED: nobody decided in time\. No approval was written\.$/);
    assert.equal(h.tg.of("answerCallbackQuery").at(-1).body.text, "Already decided: expired.");

    const late = harness(); // the request expires between the expiry sweep and the tap being handled
    const r2 = late.request();
    await late.bot.tick();
    late.tap(OWNER, late.tg.sent(111)[0]);
    const realFetch = late.tg.fetch;
    late.client.getUpdates = async (offset, timeout) => { late.advance(31 * 60_000); return lib.telegramClient({ token: TOKEN, fetch: realFetch }).getUpdates(offset, timeout); };
    await late.bot.tick();
    assert.equal(late.hasApproval(), false);
    assert.equal(late.file(r2.id).status, "expired");
    assert.equal(late.tg.of("answerCallbackQuery").at(-1).body.text, "This request expired. No approval was written.");
  });

  await t("a callback for a request the bot never posted writes nothing", async () => {
    const h = harness();
    const nonce = "ab".repeat(16);
    // a pending file exists for it, with a nonce an agent chose, but this process has not posted it
    mkdirSync(lib.requestsDir(h.common), { recursive: true });
    lib.writeJson(lib.requestPath(h.common, "aaaaaaaaaaaa"), { ...lib.buildRequest({ projectRef: REF, versions: [V1] }, { id: "aaaaaaaaaaaa", now: h.now() }), status: "posted", nonce });
    h.tg.push({ callback_query: { id: "cq", from: { id: 111 }, data: `aaaaaaaaaaaa:a:${nonce}`, message: { message_id: 5, chat: { id: 111 } } } });
    h.tg.push({ callback_query: { id: "cq", from: { id: 111 }, data: `bbbbbbbbbbbb:a:${nonce}`, message: { message_id: 6, chat: { id: 111 } } } });
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.hasApproval(), false);
    assert.equal(h.file("aaaaaaaaaaaa").status, "expired");
    assert.match(h.file("aaaaaaaaaaaa").reason, /restarted/);
    assert.equal(h.tg.of("sendMessage").length, 0);
    assert.deepEqual(h.tg.of("answerCallbackQuery").map((c) => c.body.text), ["Already decided: expired.", "This request is no longer valid. Ask for a new one."]);
    assert.match(h.tg.of("editMessageText")[0].body.text, /Request bbbbbbbbbbbb is no longer valid/);
  });

  await t("the approval is what was POSTED, not what the request file says at tap time", async () => {
    const h = harness();
    const r = h.request({ ttlMinutes: 30 });
    await h.bot.tick();
    // after the message is in Telegram, the file is rewritten to a wider request
    lib.writeJson(lib.requestPath(h.common, r.id), { ...h.file(r.id), projectRef: "otherprod00000000000", versions: [V1, V2, "20270101000000"], ttlMinutes: 240, status: "posted" });
    h.tap(OWNER, h.tg.sent(111)[0]);
    await h.bot.tick();
    const a = h.approval().approval;
    assert.equal(a.projectRef, REF);
    assert.deepEqual(a.versions, [V1]);
    assert.equal(Date.parse(a.expiresAt) - Date.parse(a.issuedAt), 30 * 60_000);
    assert.equal(h.file(r.id).projectRef, REF, "the file is rewritten from the posted content");
    assert.deepEqual(h.file(r.id).versions, [V1]);
    // the same file set back to pending is not picked up again in this run: an id is used once
    lib.writeJson(lib.requestPath(h.common, r.id), { ...r, versions: [V1, V2] });
    await h.bot.tick();
    assert.equal(h.tg.of("sendMessage").length, 2);
  });

  await t("request files that are not valid pending requests are never posted", async () => {
    const h = harness();
    const good = lib.buildRequest({ projectRef: REF, versions: [V1] }, { id: "cccccccccccc", now: h.now() });
    const put = (id, record) => lib.writeJson(lib.requestPath(h.common, id), record);
    mkdirSync(lib.requestsDir(h.common), { recursive: true });
    put("cccccccccccc", { ...good, id: "dddddddddddd" }); // id does not match the file name
    put("eeeeeeeeeeee", { ...good, id: "eeeeeeeeeeee", versions: ["1"] });
    put("ffffffffffff", { ...good, id: "ffffffffffff", status: "approved", by: "owner" }); // a file claiming to be approved means nothing
    put("111111111111", { ...good, id: "111111111111", expiresAt: new Date(h.now() + 24 * 3_600_000).toISOString() });
    put("222222222222", { ...good, id: "222222222222", note: "a\nb" });
    put("333333333333", { ...good, id: "333333333333", kind: "exception" });
    writeFileSync(join(lib.requestsDir(h.common), "444444444444.json"), "{not json");
    writeFileSync(join(lib.requestsDir(h.common), "notes.json"), JSON.stringify(good));
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.tg.of("sendMessage").length, 0);
    assert.equal(h.hasApproval(), false);
    for (const id of ["cccccccccccc", "eeeeeeeeeeee", "111111111111", "222222222222", "333333333333"]) assert.equal(h.file(id).status, "invalid", id);
    assert.equal(h.file("ffffffffffff").status, "approved");
  });

  await t("Telegram errors and junk updates never stop the loop; a failed post is retried", async () => {
    const h = harness();
    const r = h.request();
    h.tg.fail.add("sendMessage");
    assert.equal(await h.bot.tick(), false);
    assert.equal(h.file(r.id).status, "pending");
    h.tg.fail.clear();
    for (const junk of [{ callback_query: null }, { callback_query: {} }, { callback_query: { id: "x", from: null, data: 5 } }, { message: { text: "hi", chat: { id: 111 } } }, {}]) h.tg.push(junk);
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.file(r.id).status, "posted");
    h.tg.fail.add("answerCallbackQuery");
    h.tg.fail.add("editMessageText");
    h.tap(OWNER, h.tg.sent(111).at(-1));
    assert.equal(await h.bot.tick(), true);
    assert.equal(h.approval().ok, true, "the approval does not depend on the follow-up messages");
    assert.equal(h.file(r.id).status, "approved");
  });

  await t("at most 5 requests wait for a tap at once", async () => {
    const h = harness({ approvers: [OWNER] });
    for (let k = 0; k < 7; k++) h.request();
    await h.bot.tick();
    assert.equal(h.tg.of("sendMessage").length, botMod.MAX_OPEN);
    h.tap(OWNER, h.tg.sent(111)[0], { data: rejectData(h.tg.sent(111)[0]) });
    await h.bot.tick();
    await h.bot.tick();
    assert.equal(h.tg.of("sendMessage").length, botMod.MAX_OPEN + 1);
  });

  const BOT = join(AP, "bot.mjs");
  const PAIR = join(AP, "pair.mjs");
  await t("bot and pair refuse without an interactive terminal, and write nothing", () => {
    const p = project();
    for (const args of [[BOT], [PAIR, "pair", "--label", "owner"], [PAIR, "remove", "--label", "owner"], [PAIR, "list"]]) {
      const r = spawnSync(process.execPath, args, { cwd: p.root, encoding: "utf8", input: "yes\n", env: { ...process.env, MAPLE_APPROVAL_BOT_TOKEN: TOKEN } });
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stdout, /refused: this must be run by the owner in an interactive terminal/);
      assert.equal((r.stdout + r.stderr).includes(TOKEN), false);
    }
    assert.deepEqual(lib.readApprovers(p.common), [OWNER, SECOND]);
    assert.equal(existsSync(lib.heartbeatPath(p.common)), false);
  });

  await t("bot start: --service, no approvers, no token and unverified TLS are refused; a start names its approvers", async () => {
    const tty = { isTTY: true };
    const run = async (argv, over = {}) => { const said = []; const p = over.p ?? project(); const code = await botMod.main(argv, { stdin: tty, env: { MAPLE_APPROVAL_BOT_TOKEN: TOKEN }, cwd: p.root, say: (s) => said.push(s), fetch: fakeTelegram().fetch, rounds: 1, ...over }); return { code, said: said.join("\n"), p }; };
    assert.match((await run(["--service"])).said, /--service .* not supported yet/);
    assert.equal((await run(["--service"])).code, 2);
    const none = await run([], { p: project({ approvers: [] }) });
    assert.equal(none.code, 1);
    assert.match(none.said, /no approver is paired/);
    const emptyList = project({ approvers: [] });
    lib.writeApprovers(emptyList.common, [{ id: "111", label: "owner", chatId: 111 }, { id: 5, label: "Not Valid", chatId: 5 }]);
    assert.match((await run([], { p: emptyList })).said, /no approver is paired/);
    assert.match((await run([], { env: {} })).said, /MAPLE_APPROVAL_BOT_TOKEN is not set/);
    assert.match((await run([], { env: { MAPLE_APPROVAL_BOT_TOKEN: TOKEN, NODE_TLS_REJECT_UNAUTHORIZED: "0" } })).said, /NODE_TLS_REJECT_UNAUTHORIZED/);
    assert.match((await run([], { cwd: tmpdir() })).said, /inside the project's git repository|no approver is paired/);
    const env = { MAPLE_APPROVAL_BOT_TOKEN: TOKEN };
    const ok = await run([], { env });
    assert.equal(ok.code, 0);
    assert.match(ok.said, /running as @approval_test_bot/);
    assert.match(ok.said, /approvers \(fixed until restart\): owner \(Telegram id 111\), second-approver \(Telegram id 222\)/);
    assert.equal("MAPLE_APPROVAL_BOT_TOKEN" in env, false);
    assert.equal(ok.said.includes(TOKEN), false);
  });

  await t("single instance: bot and pair refuse while another approver process is alive for the project", async () => {
    const p = project();
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    try {
      const io = (said) => ({ stdin: { isTTY: true }, env: { MAPLE_APPROVAL_BOT_TOKEN: TOKEN }, cwd: p.root, say: (s) => said.push(s), fetch: fakeTelegram().fetch, rounds: 1 });
      const beat = (pid, agoMs = 0) => lib.writeJson(lib.heartbeatPath(p.common), { pid, at: new Date(Date.now() - agoMs).toISOString() });
      beat(other.pid);
      assert.equal(lib.otherInstance(p.common), other.pid);
      let said = [];
      assert.equal(await botMod.main([], io(said)), 1);
      assert.match(said.join("\n"), new RegExp(`already running for this project \\(pid ${other.pid}\\)\\. Stop it first`));
      said = [];
      assert.equal(await pairMod.main(["pair", "--label", "owner"], io(said)), 1);
      assert.match(said.join("\n"), new RegExp(`already running for this project \\(pid ${other.pid}\\)`));
      assert.deepEqual(lib.readJson(lib.heartbeatPath(p.common)).pid, other.pid, "the refused start left the other's heartbeat alone");

      beat(other.pid, 91_000); // alive pid, stale heartbeat: not a running approver
      assert.equal(lib.otherInstance(p.common), null);
      beat(process.pid); // our own heartbeat
      assert.equal(lib.otherInstance(p.common), null);
      beat(other.pid);
      await new Promise((resolve) => { other.once("exit", resolve); other.kill(); });
      assert.equal(lib.otherInstance(p.common), null, "a fresh heartbeat of a dead pid does not block a start");
      said = [];
      assert.equal(await botMod.main([], io(said)), 0);
      assert.match(said.join("\n"), /running as @approval_test_bot/);
    } finally {
      other.kill();
    }
  });

  await t("hook: the approvals tree is found through a git dir that is not named .git", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tga-"))).replace(/\\/g, "/");
    roots.push(root);
    mkdirSync(join(root, "work"));
    spawnSync("git", ["init", "-q", "-b", "main", "--separate-git-dir", join(root, "gd"), join(root, "work")]);
    const cwd = `${root}/work`;
    const bash = (command) => evaluate({ tool_name: "Bash", cwd, tool_input: { command } });
    assert.match((await bash("rm -rf ../gd/maple/approvals")).deny, /maple\/approvals/);
    assert.match((await bash(`echo '[]' > "${root}/gd/maple/approvals/approvers.json"`)).deny, /prod-migration-guard/);
    assert.match((await evaluate({ tool_name: "Write", cwd, tool_input: { file_path: `${root}/gd/maple/approvals/approvers.json`, content: "[]" } })).deny, /BLOCKED/);
    assert.equal((await bash("cat ../gd/maple/approvals/log.jsonl")).deny, undefined);
    assert.equal((await bash("rm -rf src/maple/approvals")).deny, undefined);
    assert.equal((await evaluate({ tool_name: "Write", cwd, tool_input: { file_path: `${cwd}/src/maple/approvals/x.ts`, content: "x" } })).deny, undefined);
  });

  // ------------------------------------------------------------------------------------------ pairing

  const pairing = async ({ answer, messages, waitMs = 60_000, existing = [] }) => {
    const p = project({ approvers: existing });
    const tg = fakeTelegram();
    tg.push({ message: { text: "424242", chat: { id: 333, type: "private" }, from: { id: 333, first_name: "Earlier" } } }); // sent before the code existed
    const said = [];
    const asked = [];
    let clock = Date.now();
    const client = lib.telegramClient({ token: TOKEN, fetch: tg.fetch });
    const realGet = client.getUpdates;
    let polls = 0;
    client.getUpdates = async (offset, timeout) => {
      if (polls++ === 1) for (const m of messages) tg.push({ message: m });
      if (polls > 2) clock += 30_000;
      return realGet(offset, timeout);
    };
    const code = await pairMod.runPair({ commonDir: p.common, label: "owner", client, say: (s) => said.push(s), ask: async (q) => { asked.push(q); return answer; }, now: () => clock, code: "424242", waitMs, pollSeconds: 0 });
    return { code, said: said.join("\n"), asked, tg, ...p };
  };
  const fromOwner = { text: " 424242 ", chat: { id: 111, type: "private" }, from: { id: 111, first_name: "Olive", last_name: "Owner‮", username: "olive_o" } };

  await t("pair: the code from a private chat plus a typed yes adds the approver", async () => {
    const r = await pairing({
      answer: "yes",
      existing: [{ ...SECOND }, { id: 111, label: "old-label", chatId: 111, addedAt: "x" }],
      messages: [
        { text: "424243", chat: { id: 444, type: "private" }, from: { id: 444, first_name: "Wrong code" } },
        { text: "424242", chat: { id: -100, type: "group" }, from: { id: 555, first_name: "In a group" } },
        { text: "424242", chat: { id: 666, type: "private" }, from: { id: 666, is_bot: true, first_name: "A bot" } },
        fromOwner,
        { text: "424242", chat: { id: 777, type: "private" }, from: { id: 777, first_name: "Too late" } },
      ],
    });
    assert.equal(r.code, 0);
    assert.match(r.said, /send this code to the bot in a private chat: 424242/);
    assert.match(r.said, /name {7}: Olive Owner @olive_o\n {2}Telegram id: 111/);
    assert.equal(r.asked.length, 1);
    const list = lib.readApprovers(r.common);
    assert.deepEqual(list.map((a) => [a.id, a.label, a.chatId]), [[222, "second-approver", 222], [111, "owner", 111]]);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(lib.approversPath(r.common), "utf8"))[1]).sort(), ["addedAt", "chatId", "id", "label"]);
    assert.equal(r.tg.sent(111).length, 1);
  });

  await t("pair: anything but a typed yes writes nothing", async () => {
    for (const answer of ["no", "", "y", "YES", "yes please"]) {
      const r = await pairing({ answer, messages: [fromOwner] });
      assert.equal(r.code, 1, JSON.stringify(answer));
      assert.match(r.said, /not confirmed; nothing written/);
      assert.equal(existsSync(lib.approversPath(r.common)), false);
    }
  });

  await t("pair: no matching message in time writes nothing and never asks", async () => {
    const r = await pairing({ answer: "yes", messages: [{ text: "000000", chat: { id: 111, type: "private" }, from: { id: 111, first_name: "x" } }], waitMs: 5 * 60_000 });
    assert.equal(r.code, 1);
    assert.equal(r.asked.length, 0);
    assert.match(r.said, /No message with that code arrived in time; nothing written/);
    assert.equal(existsSync(lib.approversPath(r.common)), false);
  });

  await t("pair: list and remove", async () => {
    const p = project();
    const said = [];
    const io = { stdin: { isTTY: true }, env: {}, cwd: p.root, say: (s) => said.push(s) };
    assert.equal(await pairMod.main(["list"], io), 0);
    assert.match(said.join("\n"), /owner {2}Telegram id 111[\s\S]*second-approver {2}Telegram id 222/);
    assert.equal(await pairMod.main(["remove", "--label", "second-approver"], io), 0);
    assert.deepEqual(lib.readApprovers(p.common).map((a) => a.label), ["owner"]);
    assert.equal(await pairMod.main(["remove", "--label", "nobody"], io), 1);
    assert.equal(await pairMod.main(["pair", "--label", "Bad Label"], io), 2);
    assert.equal(await pairMod.main(["pair", "--label", "owner"], io), 1); // no token in env
    assert.match(said.at(-1), /MAPLE_APPROVAL_BOT_TOKEN is not set/);
    assert.equal(await pairMod.main(["approve"], io), 2);
  });

  // ------------------------------------------------------------------------------------------ under maple-secret

  await t("under maple-secret a prompt line reaches the terminal at once and the token is redacted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tga-"));
    roots.push(dir);
    const child = join(dir, "child.mjs");
    writeFileSync(child, [
      `import { lineWriter } from ${JSON.stringify(pathToFileURL(join(AP, "lib.mjs")).href)};`,
      "const say = lineWriter();",
      'say("PROMPT type yes: ");',
      "setTimeout(() => { say(`token=${process.env.MAPLE_APPROVAL_BOT_TOKEN}`); say('END'); }, 2500);",
    ].join("\n"));
    const secret = join(HERE, "..", "secrets", "maple-secret.mjs");
    const seen = await new Promise((resolve) => {
      const c = spawn(process.execPath, [secret, "run", "--env", "MAPLE_APPROVAL_BOT_TOKEN=Test-Approval-Bot-Token", "--", process.execPath, child], {
        env: { ...process.env, MAPLE_CRED_TEST_APPROVAL_BOT_TOKEN: TOKEN }, stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let promptAt = 0;
      c.stdout.on("data", (b) => { out += b; if (!promptAt && out.includes("PROMPT type yes: ")) promptAt = Date.now(); });
      c.on("close", (code) => resolve({ code, out, promptAt, closedAt: Date.now() }));
    });
    assert.equal(seen.code, 0);
    assert.ok(seen.promptAt > 0 && seen.closedAt - seen.promptAt > 1500, `the prompt was held back (${seen.closedAt - seen.promptAt} ms before exit)`);
    assert.equal(seen.out.includes(TOKEN), false);
    assert.match(seen.out, /token=\[REDACTED:Test-Approval-Bot-Token\]/);
    assert.match(seen.out, /END/);
  });
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}

console.log(`\n${n} telegram-approvals tests passed`);
