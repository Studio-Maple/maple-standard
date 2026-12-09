#!/usr/bin/env node
// /ticket CLI (docs/session-tickets.md). The /ticket command tells the session to run it; the model never hand-edits the cache.
//   cli.mjs [show]                       current ticket
//   cli.mjs T913 | #T913 | 913           bind, or switch to, that board task
//   cli.mjs new "<title>"                create a task from the title and bind to it
//   cli.mjs log "<what was done>"        append a progress note to the open ticket
//   cli.mjs done                         unbind
// Options: --session <id> (else env CLAUDE_SESSION_ID), --cwd <dir>. The desk is called through maple-secret (token never seen).
// After every successful call the binding is cached in <main checkout>/.maple/tickets/<session>.json (what the hooks read).
// Exit 0 ok, 1 desk refused / not available, 2 usage.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callDesk, loadTickets, logEvent, readCache, resolveDesk, taskRefOf, writeCache } from "./lib.mjs";

const USAGE = 'usage: /ticket [T###] | new "<title>" | log "<what was done>" | done';

/** Returns { code, stdout, stderr }. `deps.call` replaces the desk call (tests). */
export function main(argv, { env = process.env, now = new Date(), call = callDesk } = {}) {
  const out = (code, msg) => ({ code, stdout: code === 0 ? `${msg}\n` : "", stderr: code === 0 ? "" : `ticket: ${msg}\n` });
  const rest = [];
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--session" || argv[i] === "--cwd") o[argv[i].slice(2)] = argv[++i] ?? "";
    else rest.push(argv[i]);
  }
  const sessionId = (o.session || env.CLAUDE_SESSION_ID || "").trim();
  if (!sessionId) return out(2, "no session id (pass --session or set CLAUDE_SESSION_ID)");
  const cwd = o.cwd ? resolve(o.cwd) : process.cwd();
  const cfg = loadTickets(cwd);
  if (!cfg) return out(1, "tickets are off or this folder has no maple.config.json");
  if (!cfg.tokenRef) return out(1, "desk not configured: set maplework.writeTokenRef in maple.config.json (docs/session-tickets.md)");
  const desk = resolveDesk(cfg.main, env);
  if (!desk) return out(1, "no desk for this repo (no local entry in the MapleLens desks file)");
  const target = { apiUrl: desk.apiUrl, tokenRef: cfg.tokenRef };
  const cache = readCache(cfg.main, sessionId);
  const save = (patch) => writeCache(cfg.main, sessionId, { ...cache, ...patch }, now);
  const ev = (kind, extra = {}) => logEvent(cfg, { sessionId, kind, ...extra }, now);
  const asError = (r) => {
    if (r.kind === "old") return out(1, "the desk does not know tickets yet (404): restart it on newer code");
    if (r.kind === "down") return out(1, "the desk is not reachable");
    if (r.kind === "no-credential") return out(1, `credential "${cfg.tokenRef}" is not stored (maple-secret)`);
    return out(1, `${r.body?.error ?? r.status}: ${r.body?.message ?? "the desk refused"}`);
  };
  const bound = (t) => `#${String(t.task_ref).replace(/^#/, "")}`;

  const [first = "show", ...args] = rest;
  const cmd = first.toLowerCase();
  const text = args.join(" ").trim();

  if (cmd === "show") {
    const r = call(target, "GET", `/v1/tickets/current?session_id=${encodeURIComponent(sessionId)}`, undefined, { timeoutMs: 3000, env });
    if (r.kind !== "ok") return cache.ticket ? out(0, `ticket (cached, desk unavailable): ${bound(cache.ticket)}`) : asError(r);
    const t = r.body?.ticket ?? null;
    save({ ticket: t, ...(t ? { lastLogAt: t.lastLogAt ?? t.last_log_at ?? cache.lastLogAt } : { writesSinceLog: 0, lastLogAt: null }) });
    return out(0, t ? `ticket: ${bound(t)} (open since ${t.opened_at}); ${cache.writesSinceLog} change(s) since the last log` : 'no ticket: bind one with /ticket T### or /ticket new "title"');
  }
  if (cmd === "done" || cmd === "unbind") {
    const r = call(target, "POST", "/v1/tickets/unbind", { session_id: sessionId, reason: text || "done" }, { timeoutMs: 3000, env });
    if (r.kind !== "ok") return asError(r);
    save({ ticket: null, writesSinceLog: 0, lastLogAt: null, lastNudgeAt: null });
    ev("unbind", { task_ref: r.body?.ticket?.task_ref ?? null });
    return out(0, r.body?.unbound ? `ticket closed: ${bound(r.body.ticket)}` : "no ticket was open");
  }
  if (cmd === "log") {
    if (!text) return out(2, `log needs text. ${USAGE}`);
    if (text.length > 1000) return out(2, "log text is limited to 1000 characters");
    const r = call(target, "POST", "/v1/tickets/log", { session_id: sessionId, text }, { timeoutMs: 3000, env });
    if (r.kind === "http" && r.status === 409 && r.body?.error === "no_active_ticket") {
      save({ ticket: null });
      return out(1, 'no open ticket on the desk: bind first with /ticket T### or /ticket new "title"');
    }
    if (r.kind !== "ok") return asError(r);
    save({ writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null });
    ev("log", { task_ref: cache.ticket?.task_ref ?? r.body?.entry?.task_ref ?? null });
    return out(0, `logged on ${r.body?.entry?.task_ref ?? cache.ticket?.task_ref ?? "the open ticket"}`);
  }
  if (cmd === "new") {
    if (!text) return out(2, `new needs a title. ${USAGE}`);
    const r = call(target, "POST", "/v1/tickets/tasks", { title: text, bind: true, session_id: sessionId }, { timeoutMs: 5000, env });
    if (r.kind !== "ok") return asError(r);
    const t = r.body?.ticket ?? { task_ref: r.body?.task_ref };
    save({ ticket: t, writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null });
    ev("new", { task_ref: r.body?.task_ref ?? null });
    return out(0, `created and bound ${r.body?.task_ref ?? bound(t)}: ${r.body?.title ?? text}`);
  }

  const ref = taskRefOf(first);
  if (!ref) return out(2, `unknown argument "${first}". ${USAGE}`);
  const r = call(target, "POST", "/v1/tickets", { session_id: sessionId, task_ref: ref }, { timeoutMs: 3000, env });
  if (r.kind !== "ok") return asError(r);
  const t = r.body?.ticket;
  if (!t) return out(1, "the desk answered without a ticket");
  const unchanged = r.body?.unchanged === true;
  save({ ticket: t, ...(unchanged ? {} : { writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null }) });
  ev(unchanged ? "bind-unchanged" : r.body?.switched ? "switch" : "bind", { task_ref: t.task_ref });
  return out(0, unchanged ? `already on ${bound(t)}` : r.body?.switched ? `switched to ${bound(t)}${r.body?.previous?.task_ref ? ` (from ${r.body.previous.task_ref})` : ""}` : `bound to ${bound(t)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = main(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
