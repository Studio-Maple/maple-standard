#!/usr/bin/env node
// SessionStart + Stop + SessionEnd hook for session tickets (docs/session-tickets.md). The PreToolUse half is
// guards/ticket-guard.mjs inside the dispatcher. Fail OPEN everywhere: any error -> stderr, exit 0; never blocks without a reason it owns.
//   SessionStart  health-check the desk (short timeout), cache the answer, tell the session how to bind (additionalContext;
//                 a loud systemMessage when the desk is down / unconfigured / too old). A resumed session keeps its ticket.
//   Stop          bound session with changes since its last log -> block the stop once ("Log what you did on your ticket");
//                 warn mode: systemMessage only. stop_hook_active (already continued once) -> allow.
//   SessionEnd    unbind (best effort, short timeout).
//   PostToolUse / UserPromptSubmit
//                 progress heartbeat (D097): a held ticket with no /ticket log for maplework.heartbeatMinutes (default 50)
//                 -> a nudge, at most once per 10 min. Local cache only, never the network.
//   PreToolUse / PostToolUse on AskUserQuestion
//                 owner-question mirror (D097): wait / unwait on the desk, tight timeout, fail open; the question text, plus its cleaned options when the desk advertises owner_options.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callDesk, loadTickets, logEvent, readCache, resolveServing, withApp, writeCache } from "../scripts/tickets/lib.mjs";

export const HEALTH_TIMEOUT_MS = 1500; // desk request
export const HEALTH_HARD_MS = 10000; // whole call at session start: on a busy machine the secret wrapper alone takes seconds
export const END_TIMEOUT_MS = 1500; // desk request
export const END_HARD_MS = 8000; // whole call at session end, same reason as HEALTH_HARD_MS (a lost unbind leaves the ticket held on the desk)
export const NUDGE_THROTTLE_MS = 10 * 60000;
export const MIRROR_TIMEOUT_MS = 1000; // desk request
export const MIRROR_HARD_MS = 1500; // whole call, secret-wrapper start included: the question is never held longer
export const QUESTION_MAX = 192;
export const OPTION_LABEL_MAX = 60;
export const OPTION_DESC_MAX = 300;
export const LOG_REASON = 'Log what you did on your ticket: /ticket log "..."';

const refOf = (t) => `#${String(t.task_ref).replace(/^#/, "")}`;

/** The first question of an AskUserQuestion input, trimmed to QUESTION_MAX; "" when there is none. Never the answers. */
export function questionText(toolInput) {
  const q = Array.isArray(toolInput?.questions) ? toolInput.questions[0] : null;
  const text = typeof q?.question === "string" ? q.question : typeof toolInput?.question === "string" ? toolInput.question : "";
  return text.replace(/\s+/g, " ").trim().slice(0, QUESTION_MAX);
}

/**
 * The first question's options for the desk (only sent when health advertised `owner_options: 1`): [{label, description?, recommended?}].
 * A trailing " (Recommended)" is stripped from the label and sets recommended: true. Labels 1-60 chars, unique ignoring case;
 * description truncated to 300; at most 4 entries; fewer than 2 valid entries -> undefined (no options sent).
 */
export function questionOptions(toolInput) {
  const q = Array.isArray(toolInput?.questions) ? toolInput.questions[0] : null;
  if (!Array.isArray(q?.options)) return undefined;
  const out = [], seen = new Set();
  for (const o of q.options) {
    let label = typeof o === "string" ? o : typeof o?.label === "string" ? o.label : "";
    label = label.replace(/\s+/g, " ").trim();
    const recommended = /\s*\(recommended\)$/i.test(label);
    if (recommended) label = label.replace(/\s*\(recommended\)$/i, "").trim();
    if (!label || label.length > OPTION_LABEL_MAX || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    const description = typeof o?.description === "string" ? o.description.replace(/\s+/g, " ").trim().slice(0, OPTION_DESC_MAX) : "";
    out.push({ label, ...(description ? { description } : {}), ...(recommended ? { recommended: true } : {}) });
    if (out.length === 4) break;
  }
  return out.length >= 2 ? out : undefined;
}

/** Heartbeat. Returns the nudge text (and stamps lastNudgeAt) when the held ticket is overdue and not nudged in the last 10 min. */
export function heartbeatNudge(cfg, sessionId, cache, now) {
  if (!cache.ticket?.task_ref || cache.waiting) return null; // a waiting session has nothing to log
  const base = Date.parse(cache.lastLogAt ?? cache.ticket.opened_at ?? "");
  if (Number.isNaN(base)) {
    writeCache(cfg.main, sessionId, { ...cache, lastLogAt: now.toISOString() }, now); // no clock yet: start it now
    return null;
  }
  const idle = now.getTime() - base;
  if (idle < cfg.heartbeatMs) return null;
  const last = Date.parse(cache.lastNudgeAt ?? "");
  if (!Number.isNaN(last) && now.getTime() - last < NUDGE_THROTTLE_MS) return null;
  writeCache(cfg.main, sessionId, { ...cache, lastNudgeAt: now.toISOString() }, now);
  return `Ticket ${refOf(cache.ticket)} has had no progress log for ${Math.floor(idle / 60000)} min. Log one now: /ticket log "<what you did, what's next>"`;
}

/** Core. Returns { out } (hook JSON or null). `deps`: now(), call(target, method, path, body, opts), serving(cfg). */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const cfg = loadTickets(cwd);
  const sessionId = typeof input?.session_id === "string" && input.session_id ? input.session_id : null;
  if (!cfg || !sessionId) return { out: null };
  const now = deps.now ? deps.now() : new Date();
  const call = deps.call ?? callDesk;
  const event = input?.hook_event_name;
  const ev = (kind, extra = {}) => logEvent(cfg, { sessionId, kind, mode: cfg.mode, ...extra }, now);
  const cache = readCache(cfg.main, sessionId);

  if (event === "SessionStart") {
    const problem = (reason, text) => {
      writeCache(cfg.main, sessionId, { ...cache, desk: { up: false, reason, checkedAt: now.toISOString() } }, now);
      ev("session-start", { desk: reason });
      const tail = reason === "slow" ? `Bind a ticket before changing anything: /ticket T### or /ticket new "title" (the command waits longer than this check${cfg.mode === "block" ? "; changes are blocked until then" : ""}).` : "Sessions here are meant to work under a board-task ticket; this one cannot get one right now (not blocking).";
      const msg = `TICKETS: ${text}. ${tail}`;
      return { out: { systemMessage: msg, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: msg } } };
    };
    const serving = (deps.serving ?? resolveServing)(cfg);
    if (!serving.ok) {
      ev("session-start", { desk: "none-serves" }); // nothing serves this project: stay silent
      return { out: null };
    }
    const desk = serving;
    const r = call({ apiUrl: desk.apiUrl, tokenRef: desk.tokenRef }, "GET", "/v1/tickets/health", undefined, { timeoutMs: HEALTH_TIMEOUT_MS, hardMs: HEALTH_HARD_MS });
    if (r.kind === "old") return problem("old", `the desk at ${desk.apiUrl} does not know tickets yet (restart it on newer code)`);
    if (r.kind === "no-credential") return problem("no-credential", `credential "${desk.tokenRef}" is not stored`);
    if (r.kind === "slow") return problem("slow", `the desk check at ${desk.apiUrl} timed out before an answer (this machine is busy; the desk is not known to be down)`);
    if (r.kind !== "ok") return problem("down", `the desk at ${desk.apiUrl} is not reachable`);
    const apps = Array.isArray(r.body?.apps) ? r.body.apps : null;
    const sendApp = desk.appKey && apps?.includes(desk.appKey) ? desk.appKey : null;
    if (desk.shared && !sendApp) { // a shared desk that cannot take this project's app (older desk, or the app is unknown): silent
      const reason = apps ? "unknown-app" : "no-app-support";
      writeCache(cfg.main, sessionId, { ...cache, desk: { up: false, silent: true, reason, apps, checkedAt: now.toISOString() } }, now);
      ev("session-start", { desk: reason });
      return { out: null };
    }
    writeCache(cfg.main, sessionId, { ...cache, desk: { up: true, apiUrl: desk.apiUrl, app: r.body?.app ?? null, apps, sendApp, ownerQueue: Number(r.body?.owner_queue) === 1, ownerOptions: Number(r.body?.owner_options) === 1, checkedAt: now.toISOString() } }, now);
    ev("session-start", { desk: "up", app: r.body?.app ?? null });
    const held = cache.ticket?.task_ref ? ` This session already holds ${cache.ticket.task_ref}.` : "";
    const ctx = `Session tickets (${cfg.mode} mode): the desk${r.body?.app ? ` for ${r.body.app}` : ""} at ${desk.apiUrl} is up.${held} Bind a ticket before changing anything: /ticket T### or /ticket new "title". Switch tickets when you move to another task; log what you did with /ticket log "...".`;
    return { out: { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ctx } } };
  }

  if (event === "PreToolUse") {
    if (input?.tool_name !== "AskUserQuestion" || !cache.ticket?.task_ref || cache.desk?.silent) return { out: null };
    const text = questionText(input.tool_input);
    const sv = (deps.serving ?? resolveServing)(cfg);
    const desk = sv.ok ? sv : null;
    const app = cache.desk?.sendApp ?? null;
    const dcall = (m, pth, body, o) => call({ apiUrl: desk.apiUrl, tokenRef: desk.tokenRef }, m, ...withApp(m, pth, body, app), o);
    let verdict = "no-desk";
    if (desk && cache.desk?.up === true && cache.desk.ownerQueue === false) verdict = "old"; // health said: no owner_queue capability
    else if (desk) {
      const started = Date.now();
      const options = cache.desk?.ownerOptions === true ? questionOptions(input.tool_input) : undefined; // never to a desk that did not advertise owner_options
      const body = { session_id: sessionId, text, kind: "question" };
      let r = dcall("POST", "/v1/tickets/wait", options ? { ...body, options } : body, { timeoutMs: MIRROR_TIMEOUT_MS, hardMs: MIRROR_HARD_MS });
      if (options && r.kind === "http" && r.status === 400) { // e.g. secret_in_detail: retry once without options, inside the same 1.5 s cap
        const left = MIRROR_HARD_MS - (Date.now() - started);
        r = left > 100 ? dcall("POST", "/v1/tickets/wait", body, { timeoutMs: Math.min(MIRROR_TIMEOUT_MS, left), hardMs: left }) : r;
      }
      verdict = r.kind === "ok" ? "waiting" : r.kind;
    }
    writeCache(cfg.main, sessionId, { ...cache, ownerWait: verdict }, now);
    ev("owner-wait", { task_ref: cache.ticket.task_ref, verdict });
    return { out: null };
  }

  if (event === "PostToolUse" || event === "UserPromptSubmit") {
    let c = cache;
    if (event === "PostToolUse" && input?.tool_name === "AskUserQuestion" && ["waiting", "down", "slow"].includes(cache.ownerWait)) { // "down" / "slow" may be a timeout after the desk got it
      const sv = (deps.serving ?? resolveServing)(cfg);
      let verdict = "no-desk";
      if (sv.ok && !cache.desk?.silent) {
        const r = call({ apiUrl: sv.apiUrl, tokenRef: sv.tokenRef }, "POST", ...withApp("POST", "/v1/tickets/unwait", { session_id: sessionId }, cache.desk?.sendApp), { timeoutMs: MIRROR_TIMEOUT_MS, hardMs: MIRROR_HARD_MS });
        verdict = r.kind === "ok" ? "cleared" : r.kind;
      }
      c = { ...cache, ownerWait: null };
      writeCache(cfg.main, sessionId, c, now);
      ev("owner-unwait", { task_ref: cache.ticket?.task_ref ?? null, verdict });
    } else if (event === "PostToolUse" && input?.tool_name === "AskUserQuestion" && cache.ownerWait) {
      c = { ...cache, ownerWait: null }; // the wait never reached the desk: nothing to clear
      writeCache(cfg.main, sessionId, c, now);
    }
    const nudge = heartbeatNudge(cfg, sessionId, c, now);
    if (!nudge) return { out: null };
    ev("heartbeat-nudge", { task_ref: c.ticket.task_ref });
    return { out: { systemMessage: `tickets: ${nudge}`, hookSpecificOutput: { hookEventName: event, additionalContext: nudge } } };
  }

  if (event === "Stop") {
    if (!cache.ticket?.task_ref || cache.writesSinceLog <= 0 || cache.waiting) return { out: null };
    const firedBlock = cfg.mode === "block" && !input?.stop_hook_active;
    ev("stop", { task_ref: cache.ticket.task_ref, writes: cache.writesSinceLog, firedBlock });
    return { out: firedBlock ? { decision: "block", reason: LOG_REASON } : { systemMessage: `tickets: ${cache.writesSinceLog} change(s) on ${cache.ticket.task_ref} since the last log. ${LOG_REASON}` } };
  }

  if (event === "SessionEnd") {
    if (!cache.ticket?.task_ref) return { out: null };
    const sv = (deps.serving ?? resolveServing)(cfg);
    let verdict = "no-desk";
    if (sv.ok && !cache.desk?.silent) {
      const r = call({ apiUrl: sv.apiUrl, tokenRef: sv.tokenRef }, "POST", ...withApp("POST", "/v1/tickets/unbind", { session_id: sessionId, reason: "session-end" }, cache.desk?.sendApp), { timeoutMs: END_TIMEOUT_MS, hardMs: END_HARD_MS });
      verdict = r.kind === "ok" ? "unbound" : r.kind;
      if (r.kind === "ok") writeCache(cfg.main, sessionId, { ...cache, ticket: null, writesSinceLog: 0, waiting: null }, now);
    }
    ev("session-end", { task_ref: cache.ticket.task_ref, verdict });
    return { out: null };
  }
  return { out: null };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", () => {
    try {
      const { out } = run(JSON.parse(buf));
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    } catch (e) {
      process.stderr.write(`tickets: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
