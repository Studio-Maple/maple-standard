#!/usr/bin/env node
// SessionStart + Stop + SessionEnd hook for session tickets (docs/session-tickets.md). The PreToolUse half is
// guards/ticket-guard.mjs inside the dispatcher. Fail OPEN everywhere: any error -> stderr, exit 0; never blocks without a reason it owns.
//   SessionStart  health-check the desk (short timeout), cache the answer, tell the session how to bind (additionalContext;
//                 a loud systemMessage when the desk is down / unconfigured / too old). A resumed session keeps its ticket.
//   Stop          bound session with changes since its last log -> block the stop once ("Log what you did on your ticket");
//                 warn mode: systemMessage only. stop_hook_active (already continued once) -> allow.
//   SessionEnd    unbind (best effort, short timeout).
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callDesk, loadTickets, logEvent, readCache, resolveDesk, writeCache } from "../scripts/tickets/lib.mjs";

export const HEALTH_TIMEOUT_MS = 1500;
export const END_TIMEOUT_MS = 1500;
export const LOG_REASON = 'Log what you did on your ticket: /ticket log "..."';

/** Core. Returns { out } (hook JSON or null). `deps`: now(), call(target, method, path, body, opts), desk(main). */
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
      const msg = `TICKETS: ${text}. Sessions here are meant to work under a board-task ticket; this one cannot get one right now (not blocking).`;
      return { out: { systemMessage: msg, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: msg } } };
    };
    if (!cfg.tokenRef) return problem("unconfigured", "desk not configured (maple.config.json maplework.writeTokenRef is missing)");
    const desk = (deps.desk ?? resolveDesk)(cfg.main);
    if (!desk) return problem("no-desk", "no desk found for this repo");
    const r = call({ apiUrl: desk.apiUrl, tokenRef: cfg.tokenRef }, "GET", "/v1/tickets/health", undefined, { timeoutMs: HEALTH_TIMEOUT_MS });
    if (r.kind === "old") return problem("old", `the desk at ${desk.apiUrl} does not know tickets yet (restart it on newer code)`);
    if (r.kind === "no-credential") return problem("no-credential", `credential "${cfg.tokenRef}" is not stored`);
    if (r.kind !== "ok") return problem("down", `the desk at ${desk.apiUrl} is not reachable`);
    writeCache(cfg.main, sessionId, { ...cache, desk: { up: true, apiUrl: desk.apiUrl, app: r.body?.app ?? null, checkedAt: now.toISOString() } }, now);
    ev("session-start", { desk: "up", app: r.body?.app ?? null });
    const held = cache.ticket?.task_ref ? ` This session already holds ${cache.ticket.task_ref}.` : "";
    const ctx = `Session tickets (${cfg.mode} mode): the desk${r.body?.app ? ` for ${r.body.app}` : ""} at ${desk.apiUrl} is up.${held} Bind a ticket before changing anything: /ticket T### or /ticket new "title". Switch tickets when you move to another task; log what you did with /ticket log "...".`;
    return { out: { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ctx } } };
  }

  if (event === "Stop") {
    if (!cache.ticket?.task_ref || cache.writesSinceLog <= 0) return { out: null };
    const firedBlock = cfg.mode === "block" && !input?.stop_hook_active;
    ev("stop", { task_ref: cache.ticket.task_ref, writes: cache.writesSinceLog, firedBlock });
    return { out: firedBlock ? { decision: "block", reason: LOG_REASON } : { systemMessage: `tickets: ${cache.writesSinceLog} change(s) on ${cache.ticket.task_ref} since the last log. ${LOG_REASON}` } };
  }

  if (event === "SessionEnd") {
    if (!cache.ticket?.task_ref) return { out: null };
    const desk = (deps.desk ?? resolveDesk)(cfg.main);
    let verdict = "no-desk";
    if (desk && cfg.tokenRef) {
      const r = call({ apiUrl: desk.apiUrl, tokenRef: cfg.tokenRef }, "POST", "/v1/tickets/unbind", { session_id: sessionId, reason: "session-end" }, { timeoutMs: END_TIMEOUT_MS });
      verdict = r.kind === "ok" ? "unbound" : r.kind;
      if (r.kind === "ok") writeCache(cfg.main, sessionId, { ...cache, ticket: null, writesSinceLog: 0 }, now);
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
