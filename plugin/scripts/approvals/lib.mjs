// Owner approvals by a Telegram button (docs/telegram-approvals.md): shared paths, request validation, message
// rendering and a small Telegram Bot API client with an injected fetch.
//
// State of one project, all under <git-common-dir>/maple/approvals/ (shared by every worktree):
//   approvers.json        [{ id, label, chatId, addedAt }]   written only by pair.mjs (owner, interactive)
//   requests/<id>.json    one approval request               written by request.mjs (agent) and by bot.mjs
//   log.jsonl             one line per posted / decided / refused event (bot.mjs)
//   bot.json              { pid, at } heartbeat of the running approver process (bot.mjs)
//
// Trust: an agent may REQUEST and can never approve. The approver process is the only holder of the bot token, talks
// only to https://api.telegram.org (no host override exists), and approves only what it posted itself, from its own
// memory. Nothing in this file reads the token from anywhere but the argument it is handed.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TTL_MINUTES, MAX_TTL_MINUTES, REF_RE, VERSION_RE } from "../predeploy/migration-approval.mjs";

export const KIND = "prod-migration";
export const REQUEST_TTL_MINUTES = 30; // how long a request waits for a tap
export const HEARTBEAT_FRESH_MS = 90_000;
export const MAX_VERSIONS = 50;
export const MAX_NOTE = 200;
export const MAX_REQUESTED_BY = 80;
export const ID_RE = /^[0-9a-f]{12}$/;
export const LABEL_RE = /^[a-z0-9-]{1,32}$/;
export const NONCE_RE = /^[0-9a-f]{32}$/;
export const TOKEN_ENV = "MAPLE_APPROVAL_BOT_TOKEN";
export const TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;
const API_ORIGIN = "https://api.telegram.org"; // fixed on purpose: no env var or config can point the client elsewhere
// Control and format characters (newlines, tabs, bidi overrides, zero-width, line/paragraph separators): refused in
// agent-supplied text so a note cannot fake extra lines of the message.
const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// ---------------------------------------------------------------------------------------------- paths + small fs

export const approvalsDir = (commonDir) => join(commonDir, "maple", "approvals");
export const approversPath = (commonDir) => join(approvalsDir(commonDir), "approvers.json");
export const requestsDir = (commonDir) => join(approvalsDir(commonDir), "requests");
export const requestPath = (commonDir, id) => join(requestsDir(commonDir), `${id}.json`);
export const logPath = (commonDir) => join(approvalsDir(commonDir), "log.jsonl");
export const heartbeatPath = (commonDir) => join(approvalsDir(commonDir), "bot.json");

/** Atomic JSON write (temp file + rename; a rename replaces a planted link instead of writing through it). */
export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

export function appendLog(commonDir, entry) {
  mkdirSync(approvalsDir(commonDir), { recursive: true });
  appendFileSync(logPath(commonDir), JSON.stringify(entry) + "\n");
}

// ---------------------------------------------------------------------------------------------- approvers

const isId = (v) => Number.isSafeInteger(v) && v > 0;

/** The paired approvers, [] when the file is missing or unreadable. Entries that are not well-formed are dropped. */
export function readApprovers(commonDir) {
  const raw = readJson(approversPath(commonDir));
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => a && isId(a.id) && isId(a.chatId) && typeof a.label === "string" && LABEL_RE.test(a.label))
    .map((a) => ({ id: a.id, label: a.label, chatId: a.chatId, addedAt: typeof a.addedAt === "string" ? a.addedAt : "" }));
}

export function writeApprovers(commonDir, list) {
  mkdirSync(approvalsDir(commonDir), { recursive: true });
  writeJson(approversPath(commonDir), list);
}

// ---------------------------------------------------------------------------------------------- requests

const plainText = (v, max, name) => {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v !== "string") throw new Error(`${name} must be text`);
  const t = v.replace(/\p{Zs}+/gu, " ").trim(); // any run of Unicode spaces (no-break, ideographic, ...) reads as one space
  if (t.length > max) throw new Error(`${name} is longer than ${max} characters`);
  if (UNSAFE_TEXT_RE.test(t)) throw new Error(`${name} must be one line of plain text (no line breaks or control characters)`);
  return t;
};

/**
 * Validate the content of a request (what an approver is asked to approve). Throws a usage Error on bad input.
 * @returns {{ kind, projectRef, versions: string[], ttlMinutes: number, note: string, requestedBy: string }}
 */
export function validateContent({ kind = KIND, projectRef, versions, ttlMinutes = DEFAULT_TTL_MINUTES, note, requestedBy } = {}) {
  if (kind !== KIND) throw new Error(`unknown request kind ${JSON.stringify(kind)} (only "${KIND}")`);
  if (typeof projectRef !== "string" || !REF_RE.test(projectRef)) throw new Error("--project-ref <ref> is required (letters, digits, - and _)");
  if (!Array.isArray(versions) || versions.length === 0) throw new Error("name at least one migration version (14 digits, e.g. 20261004120000)");
  if (versions.length > MAX_VERSIONS) throw new Error(`at most ${MAX_VERSIONS} versions per request`);
  for (const v of versions) if (typeof v !== "string" || !VERSION_RE.test(v)) throw new Error(`"${v}" is not a migration version (14 digits, e.g. 20261004120000)`);
  if (!Number.isInteger(ttlMinutes) || ttlMinutes <= 0 || ttlMinutes > MAX_TTL_MINUTES) throw new Error(`--ttl-minutes must be a whole number between 1 and ${MAX_TTL_MINUTES}`);
  return {
    kind,
    projectRef,
    versions: [...new Set(versions)].sort(),
    ttlMinutes,
    note: plainText(note, MAX_NOTE, "--note"),
    requestedBy: plainText(requestedBy, MAX_REQUESTED_BY, "--requested-by") || "an agent",
  };
}

/** A fresh pending request record (does not write). */
export function buildRequest(input, { id, now = Date.now() }) {
  if (!ID_RE.test(id)) throw new Error("bad request id");
  return {
    id,
    ...validateContent(input),
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + REQUEST_TTL_MINUTES * 60_000).toISOString(),
  };
}

/**
 * Validate a request record read from disk (the file is agent-writable in principle, so nothing in it is trusted).
 * @returns {{ ok: true, request } | { ok: false, reason: string }}
 */
export function validateRequest(raw, { id, now = Date.now() }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not a JSON object" };
  if (raw.id !== id || !ID_RE.test(id)) return { ok: false, reason: "the id does not match the file name" };
  let content;
  try { content = validateContent(raw); } catch (err) { return { ok: false, reason: err.message }; }
  const created = Date.parse(raw.createdAt);
  const expires = Date.parse(raw.expiresAt);
  if (!Number.isFinite(created) || !Number.isFinite(expires)) return { ok: false, reason: "unreadable createdAt/expiresAt" };
  if (expires - created > REQUEST_TTL_MINUTES * 60_000 || expires > now + REQUEST_TTL_MINUTES * 60_000) return { ok: false, reason: `a request waits at most ${REQUEST_TTL_MINUTES} minutes` };
  if (expires <= now) return { ok: false, reason: "expired", expired: true };
  return { ok: true, request: { id, ...content, createdAt: new Date(created).toISOString(), expiresAt: new Date(expires).toISOString() } };
}

/** What a request file says right now, for `request.mjs status`: pending | approved | rejected | expired | unknown. */
export function requestStatus(commonDir, id, now = Date.now()) {
  if (!ID_RE.test(String(id))) return { status: "unknown" };
  const raw = readJson(requestPath(commonDir, id));
  if (!raw || typeof raw !== "object") return { status: "unknown" };
  const s = raw.status;
  if (s === "approved" || s === "rejected" || s === "expired") return { status: s, record: raw };
  if (s === "invalid") return { status: "rejected", record: raw };
  const expires = Date.parse(raw.expiresAt);
  if (!Number.isFinite(expires) || expires <= now) return { status: "expired", record: raw };
  return { status: "pending", posted: s === "posted", record: raw };
}

/** { fresh, at?, pid? } of the approver process heartbeat. */
export function heartbeat(commonDir, now = Date.now()) {
  const hb = readJson(heartbeatPath(commonDir));
  const at = hb && typeof hb === "object" ? Date.parse(hb.at) : NaN;
  if (!Number.isFinite(at)) return { fresh: false };
  return { fresh: now - at >= -5000 && now - at < HEARTBEAT_FRESH_MS, at: hb.at, pid: hb.pid };
}

/** pid of ANOTHER live approver process for this project (fresh heartbeat, pid alive, not this process), else null. */
export function otherInstance(commonDir, now = Date.now(), self = process.pid) {
  const hb = heartbeat(commonDir, now);
  if (!hb.fresh || !Number.isSafeInteger(hb.pid) || hb.pid <= 0 || hb.pid === self) return null;
  try { process.kill(hb.pid, 0); return hb.pid; } catch (err) { return err?.code === "EPERM" ? hb.pid : null; }
}
export const alreadyRunning = (pid) => `refused: an approver process is already running for this project (pid ${pid}). Stop it first (Ctrl+C in its terminal).`;

// ---------------------------------------------------------------------------------------------- message

/** The message an approver sees. Plain text: it is sent WITHOUT parse_mode, so nothing in it is markup. */
export function renderRequest(r) {
  const lines = [
    "Approval request: production migration",
    `Project ref: ${r.projectRef}`,
    `Versions (${r.versions.length}):`,
    ...r.versions.map((v) => `  ${v}`),
    `Approve = these versions may be pushed AND repaired (migration repair) on this project until the approval expires, ${r.ttlMinutes} minutes after the tap.`,
    `Requested by: ${r.requestedBy} (as written by the requester)`,
    `Request id: ${r.id}`,
    `This request expires: ${r.expiresAt} (${REQUEST_TTL_MINUTES} minutes after it was made)`,
  ];
  if (r.note) lines.push(`Note from the requester (unverified): ${r.note}`);
  return lines.join("\n");
}

export const callbackData = (id, action, nonce) => `${id}:${action}:${nonce}`;

/** `<id>:<a|r>:<nonce>` -> { id, action: "approve"|"reject", nonce } or null. */
export function parseCallbackData(data) {
  const m = /^([0-9a-f]{12}):([ar]):([0-9a-f]{32})$/.exec(String(data ?? ""));
  return m ? { id: m[1], action: m[2] === "a" ? "approve" : "reject", nonce: m[3] } : null;
}

export const keyboard = (id, nonce) => ({
  inline_keyboard: [[
    { text: "Approve", callback_data: callbackData(id, "a", nonce) },
    { text: "Reject", callback_data: callbackData(id, "r", nonce) },
  ]],
});

// ---------------------------------------------------------------------------------------------- telegram client

/** Remove the token (and anything token-shaped after "bot") from a text before it is logged or thrown. */
export function redactToken(text, token) {
  let out = String(text ?? "");
  if (token) {
    out = out.split(token).join("[token]");
    out = out.split(encodeURIComponent(token)).join("[token]");
  }
  return out.replace(/bot\d{5,20}:[A-Za-z0-9_-]{20,}/g, "bot[token]").replace(/\b\d{5,20}:[A-Za-z0-9_-]{30,}/g, "[token]");
}

/** The bot token from the environment (set by maple-secret for this process only); removed from process.env once read. */
export function takeToken(env = process.env) {
  const token = env[TOKEN_ENV];
  delete env[TOKEN_ENV];
  if (!token) return { error: `${TOKEN_ENV} is not set. Start this through maple-secret (docs/telegram-approvals.md, owner setup).` };
  if (!TOKEN_RE.test(token)) return { error: `${TOKEN_ENV} does not look like a Telegram bot token.` };
  return { token };
}

/**
 * Minimal Bot API client. The token appears only in the request URL; every error text is redacted.
 * @param {{ token: string, fetch?: typeof fetch }} o
 */
export function telegramClient({ token, fetch: fetchImpl = globalThis.fetch }) {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) throw new Error("telegramClient: no valid bot token");
  async function call(method, params = {}, timeoutMs = 20_000) {
    if (!/^[A-Za-z]+$/.test(method)) throw new Error("telegramClient: bad method name");
    let body;
    try {
      const res = await fetchImpl(`${API_ORIGIN}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      body = await res.json();
    } catch (err) {
      const why = [err?.name, err?.message, err?.cause?.code].filter(Boolean).join(" ");
      throw new Error(redactToken(`telegram ${method} failed: ${why || "network error"}`, token));
    }
    if (!body || body.ok !== true) {
      const e = new Error(redactToken(`telegram ${method} refused: ${body?.error_code ?? "?"} ${body?.description ?? ""}`.trim(), token));
      e.code = body?.error_code;
      throw e;
    }
    return body.result;
  }
  return {
    getMe: () => call("getMe"),
    /** Plain text only: no parse_mode is ever sent. */
    sendMessage: (chatId, text, replyMarkup) => call("sendMessage", { chat_id: chatId, text, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }),
    editMessageText: (chatId, messageId, text) => call("editMessageText", { chat_id: chatId, message_id: messageId, text, reply_markup: { inline_keyboard: [] } }),
    answerCallbackQuery: (callbackQueryId, text) => call("answerCallbackQuery", { callback_query_id: callbackQueryId, text }),
    getUpdates: (offset, timeoutSeconds) =>
      call("getUpdates", { ...(offset === undefined ? {} : { offset }), timeout: timeoutSeconds, allowed_updates: ["callback_query", "message"] }, (timeoutSeconds + 15) * 1000),
  };
}

// ---------------------------------------------------------------------------------------------- owner terminal

/** Text safe to print in a terminal: control and format characters removed. */
export const printable = (v) => String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 120);

/**
 * Line writer for the owner-run processes. Under maple-secret stdout is a pipe whose redactor holds back the last
 * (longest secret form - 1) characters until more output arrives, which would hide a prompt; each line is therefore
 * followed by enough spaces to push it through. On a real terminal nothing is added.
 */
export function lineWriter(stream = process.stdout, padLength = 160) {
  const pad = stream.isTTY ? "" : " ".repeat(padLength);
  return (text) => { stream.write(`${text}${pad}\n`); };
}

/** Refusals shared by bot.mjs and pair.mjs. @returns {string|null} the refusal text, or null when the process may run. */
export function ownerTerminalRefusal({ stdin = process.stdin, env = process.env } = {}) {
  if (!stdin.isTTY) return "refused: this must be run by the owner in an interactive terminal (stdin must be a TTY).";
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return "refused: NODE_TLS_REJECT_UNAUTHORIZED=0 is set; the approver only trusts a verified connection to Telegram.";
  return null;
}
