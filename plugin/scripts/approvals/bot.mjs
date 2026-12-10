#!/usr/bin/env node
// OWNER-ONLY: the approver process. Posts pending approval requests to the paired approvers in Telegram and, on a
// tap by one of them, writes the production-migration approval. docs/telegram-approvals.md
//
//   node maple-secret.mjs run --env MAPLE_APPROVAL_BOT_TOKEN=<Project>-Approval-Bot-Token -- node bot.mjs
//
// Run it in your own terminal, inside the project. It needs an interactive terminal (stdin a TTY; under maple-secret
// stdout is a pipe) and the PreToolUse hook denies every agent tool call that runs it. `--service` (no terminal) is
// reserved and not supported yet.
//
// What makes a tap count: the update came from Telegram's API over HTTPS with this bot's token, from a Telegram user
// id on the approver list this process loaded at start, pressed on a message this process sent to that approver, for
// a request this process posted, with the nonce it generated. The approval is built from the request content held in
// MEMORY since it was posted (what the message showed), never from the request file as it is at tap time.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { buildApproval, gitCommonDir, validateApproval, writeApproval } from "../predeploy/migration-approval.mjs";
import {
  alreadyRunning, appendLog, approvalsDir, heartbeatPath, keyboard, lineWriter, otherInstance, ownerTerminalRefusal, parseCallbackData, readApprovers, readJson,
  renderRequest, requestPath, requestStatus, requestsDir, takeToken, telegramClient, validateRequest, writeJson,
} from "./lib.mjs";

export const MAX_OPEN = 5; // requests waiting for a tap at once; more stay pending (an agent cannot flood the chat)
const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * @param {{ commonDir: string, client: object, approvers: {id:number,label:string,chatId:number}[], now?: () => number,
 *           say?: (text: string) => void, pollSeconds?: number }} o
 */
export function createBot({ commonDir, client, approvers, now = () => Date.now(), say = () => {}, pollSeconds = 4 }) {
  const open = new Map(); // id -> { request, nonce, text, messages: [{ approverId, chatId, messageId }] }
  const done = new Map(); // id -> final status, for this run: an id is used once
  let offset;
  const iso = () => new Date(now()).toISOString();
  const note = (action, request, extra = {}) => {
    try {
      appendLog(commonDir, {
        at: iso(), requestId: request?.id ?? null, action, byId: null, byLabel: null,
        projectRef: request?.projectRef ?? null, versions: request?.versions ?? null, expiresAt: null, ...extra,
      });
    } catch (err) { say(`log write failed: ${err.message}`); }
  };
  const attempt = async (what, fn) => {
    try { return await fn(); } catch (err) { say(`${what}: ${err.message}`); return undefined; }
  };
  const persist = (id, record) => {
    try { mkdirSync(requestsDir(commonDir), { recursive: true }); writeJson(requestPath(commonDir, id), record); } catch (err) { say(`request ${id}: file write failed: ${err.message}`); }
  };

  /** Close an open request: file, log, and the buttons on every approver's copy. */
  async function finish(entry, status, line, extra = {}, logExtra = {}) {
    const { request } = entry;
    open.delete(request.id);
    done.set(request.id, status);
    persist(request.id, { ...request, status, ...extra });
    note(status, request, logExtra);
    say(`request ${request.id}: ${status}${extra.by ? ` by ${extra.by}` : ""}`);
    for (const m of entry.messages) {
      await attempt(`request ${request.id}: message edit failed`, () => client.editMessageText(m.chatId, m.messageId, `${entry.text}\n\n${line}`));
    }
  }

  async function expire() {
    for (const entry of [...open.values()]) {
      if (Date.parse(entry.request.expiresAt) > now()) continue;
      await finish(entry, "expired", "EXPIRED: nobody decided in time. No approval was written.", { reason: "nobody decided in time" });
    }
  }

  async function post(request) {
    const nonce = randomBytes(16).toString("hex");
    const text = renderRequest(request);
    const messages = [];
    for (const a of approvers) {
      const sent = await attempt(`request ${request.id}: send to ${a.label} failed`, () => client.sendMessage(a.chatId, text, keyboard(request.id, nonce)));
      if (sent && Number.isSafeInteger(sent.message_id)) messages.push({ approverId: a.id, chatId: a.chatId, messageId: sent.message_id });
    }
    if (!messages.length) return false; // stays pending; tried again on the next round
    open.set(request.id, { request, nonce, text, messages });
    persist(request.id, {
      ...request, status: "posted", postedAt: iso(), postedTo: messages.map((m) => approvers.find((a) => a.id === m.approverId).label),
      contentSha256: createHash("sha256").update(text).digest("hex"),
    });
    note("posted", request);
    say(`request ${request.id}: posted to ${messages.length} approver(s) (${request.projectRef}: ${request.versions.join(", ")})`);
    return true;
  }

  async function scan() {
    let names;
    try { names = readdirSync(requestsDir(commonDir)); } catch { return true; }
    let ok = true;
    for (const name of names.sort()) {
      const m = /^([0-9a-f]{12})\.json$/.exec(name);
      if (!m) continue;
      const id = m[1];
      if (open.has(id) || done.has(id)) continue;
      const raw = readJson(requestPath(commonDir, id));
      if (!raw || typeof raw !== "object") continue;
      if (raw.status === "posted") { // posted by an earlier run of this process: its nonce and content are gone with that run
        const v = validateRequest(raw, { id, now: now() });
        done.set(id, "expired");
        persist(id, { ...(v.ok ? v.request : { id }), status: "expired", reason: "the approver process restarted; request again" });
        note("expired", v.ok ? v.request : { id });
        continue;
      }
      if (raw.status !== "pending") continue;
      const v = validateRequest(raw, { id, now: now() });
      if (!v.ok) {
        const status = v.expired ? "expired" : "invalid";
        done.set(id, status);
        persist(id, { id, status, reason: v.reason });
        note(status, { id });
        say(`request ${id}: ${status} (${v.reason})`);
        continue;
      }
      if (open.size >= MAX_OPEN) continue;
      if (!(await post(v.request))) ok = false;
    }
    return ok;
  }

  async function onCallback(cq) {
    const byId = cq?.from?.id;
    const approver = approvers.find((a) => a.id === byId);
    const parsed = parseCallbackData(cq?.data);
    const answer = (text) => attempt("callback answer failed", () => client.answerCallbackQuery(cq.id, text));
    if (!approver) {
      note("unknown-user", { id: parsed?.id ?? null }, { byId: Number.isSafeInteger(byId) ? byId : null });
      say(`ignored a tap from Telegram user ${Number.isSafeInteger(byId) ? byId : "?"}: not an approver`);
      await answer("You are not an approver for this project.");
      return;
    }
    const who = { byId: approver.id, byLabel: approver.label };
    if (!parsed) { note("bad-callback", null, who); await answer("This button is not valid."); return; }
    const entry = open.get(parsed.id);
    const msg = cq.message;
    if (!entry) {
      const was = done.get(parsed.id);
      note("stale-callback", { id: parsed.id }, who);
      if (was) { await answer(`Already decided: ${was}.`); return; }
      // not held by this run: say what the request file records (display only; nothing is decided from the file)
      const onFile = requestStatus(commonDir, parsed.id, now()).status;
      const known = onFile === "approved" || onFile === "rejected" || onFile === "expired";
      await answer(known ? `This request was already ${onFile}.` : "This request is no longer valid. Ask for a new one.");
      if (msg?.chat?.id === approver.chatId && Number.isSafeInteger(msg.message_id)) {
        await attempt("stale message edit failed", () => client.editMessageText(approver.chatId, msg.message_id, known
          ? `Request ${parsed.id} was already ${onFile}. This tap changed nothing.`
          : `Request ${parsed.id} is no longer valid. No approval was written.`));
      }
      return;
    }
    const ours = entry.messages.some((m) => m.approverId === approver.id && m.chatId === msg?.chat?.id && m.messageId === msg?.message_id);
    // the tap must be on a message this process sent, still showing the text it sent
    if (!sameText(entry.nonce, parsed.nonce) || !ours || msg?.text !== entry.text) {
      note("bad-callback", entry.request, who);
      await answer("This button is not valid.");
      return;
    }
    if (Date.parse(entry.request.expiresAt) <= now()) {
      await finish(entry, "expired", "EXPIRED: nobody decided in time. No approval was written.", { reason: "nobody decided in time" }, who);
      await answer("This request expired. No approval was written.");
      return;
    }
    const at = iso();
    if (parsed.action === "reject") {
      await finish(entry, "rejected", `REJECTED by ${approver.label} at ${at}. No approval was written.`, { by: approver.label, at }, who);
      await answer("Rejected.");
      return;
    }
    // approve exactly what was posted (entry.request is the copy held in memory since the message was sent)
    const { projectRef, versions, ttlMinutes } = entry.request;
    const approval = buildApproval({ projectRef, versions, ttlMinutes, now: now(), issuedBy: `telegram:${approver.label}` });
    const checked = validateApproval(approval, now());
    if (!checked.ok) throw new Error(`built an approval its own validator refuses: ${checked.reason}`);
    writeApproval(commonDir, approval);
    await finish(entry, "approved", `Approved by ${approver.label} at ${at}, valid until ${approval.expiresAt}.`,
      { by: approver.label, at, approvalExpiresAt: approval.expiresAt }, { ...who, expiresAt: approval.expiresAt });
    await answer("Approved.");
  }

  async function poll() {
    let updates;
    try {
      updates = await client.getUpdates(offset, pollSeconds);
    } catch (err) {
      if (err?.code !== 409) throw err;
      // 409 = another process is reading this bot's updates with the same token: taps may be going to it, not to us
      say("WARNING: ANOTHER PROCESS IS READING THIS BOT'S UPDATES (Telegram 409). Taps may never arrive here. Stop the other reader (a second approver process, pair.mjs, or anything else using this token). Open requests are expired; ask again once this is fixed.");
      for (const entry of [...open.values()]) {
        await finish(entry, "expired", "EXPIRED: the approver process lost its connection to Telegram (another reader on this bot). No approval was written. Ask again.", { reason: "another process was reading this bot's updates" });
      }
      return false;
    }
    for (const u of Array.isArray(updates) ? updates : []) {
      if (Number.isSafeInteger(u?.update_id)) offset = u.update_id + 1; // moved first: one bad update is never seen twice
      if (!u?.callback_query) continue; // plain messages are ignored (pairing is pair.mjs)
      try {
        await onCallback(u.callback_query);
      } catch (err) {
        say(`update ${u.update_id}: ${err.message}`);
        await attempt("callback answer failed", () => client.answerCallbackQuery(u.callback_query.id, "Failed, tap again."));
      }
    }
    return true;
  }

  return {
    open,
    /** One round: heartbeat, expiry, new requests, one long-poll. Never throws. @returns {Promise<boolean>} false when something failed */
    async tick() {
      let ok = true;
      const step = async (what, fn) => {
        try { if ((await fn()) === false) ok = false; } catch (err) { ok = false; say(`${what}: ${err.message}`); }
      };
      await step("heartbeat", () => { mkdirSync(approvalsDir(commonDir), { recursive: true }); writeJson(heartbeatPath(commonDir), { pid: process.pid, at: iso() }); });
      await step("expiry", expire);
      await step("scan", scan);
      await step("poll", poll);
      return ok;
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function main(argv, { stdin = process.stdin, env = process.env, cwd = process.cwd(), say = lineWriter(), fetch: fetchImpl = globalThis.fetch, rounds = Infinity } = {}) {
  if (argv.includes("--service")) { say("refused: --service (running without a terminal) is not supported yet; start this in your own terminal."); return 2; }
  if (argv.length) { say("usage: node bot.mjs   (through maple-secret, see docs/telegram-approvals.md)"); return 2; }
  const refusal = ownerTerminalRefusal({ stdin, env });
  if (refusal) { say(refusal); return 1; }
  const commonDir = gitCommonDir(cwd);
  if (!commonDir) { say("refused: run this inside the project's git repository."); return 1; }
  const approvers = readApprovers(commonDir);
  if (!approvers.length) { say("refused: no approver is paired for this project. Pair yourself first with pair.mjs (docs/telegram-approvals.md)."); return 1; }
  const other = otherInstance(commonDir);
  if (other) { say(alreadyRunning(other)); return 1; }
  const t = takeToken(env);
  if (t.error) { say(`refused: ${t.error}`); return 1; }
  const client = telegramClient({ token: t.token, fetch: fetchImpl });
  let me;
  try { me = await client.getMe(); } catch (err) { say(`cannot reach Telegram with this token: ${err.message}`); return 1; }
  say(`approver process running as @${me?.username ?? "?"} for ${commonDir}`);
  say(`approvers (fixed until restart): ${approvers.map((a) => `${a.label} (Telegram id ${a.id})`).join(", ")}`);
  say("Leave this terminal open. Ctrl+C stops it; agents then fall back to the terminal approval.");
  const stop = () => { try { rmSync(heartbeatPath(commonDir), { force: true }); } catch { /* best effort */ } };
  process.once("SIGINT", () => { stop(); process.exit(130); });
  const bot = createBot({ commonDir, client, approvers, say: (text) => say(`${new Date().toISOString()} ${text}`) });
  let failures = 0;
  for (let n = 0; n < rounds; n++) {
    failures = (await bot.tick()) ? 0 : failures + 1;
    if (failures) await sleep(Math.min(60_000, 2000 * 2 ** Math.min(failures - 1, 5)));
  }
  stop();
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { process.stderr.write(`${e?.message ?? e}\n`); process.exit(1); });
}
