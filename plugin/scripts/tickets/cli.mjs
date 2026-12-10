#!/usr/bin/env node
// /ticket CLI (docs/session-tickets.md). The /ticket command tells the session to run it; the model never hand-edits the cache.
//   cli.mjs [show]                       current ticket
//   cli.mjs T913 | #T913 | 913           bind, or switch to, that board task
//   cli.mjs new "<title>"                create a task from the title and bind to it
//   cli.mjs log "<what was done>"        append a progress note to the open ticket
//   cli.mjs wait "<on what>"             say the session waits on something (a WAITING: log entry; the desk stops idle notices for it)
//   cli.mjs wait --owner "<question>"    wait on the owner: posts "WAITING: owner: <question>", which is what puts it in the owner's queue
//   cli.mjs done                         unbind
// Options: --session <id> (else env CLAUDE_SESSION_ID), --cwd <dir>. The desk is called through maple-secret (token never seen).
// After every successful call the binding is cached in <main checkout>/.maple/tickets/<session>.json (what the hooks read).
// Exit 0 ok, 1 desk refused / not available, 2 usage.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callDesk, loadTickets, logEvent, readCache, resolveServing, taskRefOf, withApp, writeCache } from "./lib.mjs";

/** Whole-call cap for this CLI. A session runs it on purpose and can wait: on a busy machine the wrapper's credential read alone takes 10 s+. */
export const CLI_HARD_MS = 45000;
export const CREATE_TIMEOUT_MS = 30000; // task create = ledger add + intent commit + push on the desk; 5 s was too short and a retry made duplicates
const WAITING_PREFIX = "WAITING: "; // the desk contract: a ticket whose latest log entry starts with this is in a wait state
const OWNER_REASON = /^owner\s*:\s*/i; // the desk queues a wait for the owner only when the text after "WAITING:" starts with "owner" (case-insensitive)
const USAGE = 'usage: /ticket [T###] | new "<title>" | log "<what was done>" | wait [--owner] "<on what>" | done';

/** Returns { code, stdout, stderr }. `deps.call` replaces the desk call (tests). */
export function main(argv, { env = process.env, now = new Date(), call: rawCall = callDesk } = {}) {
  const call = (t, method, path, body, opts) => rawCall(t, method, path, body, { hardMs: CLI_HARD_MS, ...opts });
  const out = (code, msg) => ({ code, stdout: code === 0 ? `${msg}\n` : "", stderr: code === 0 ? "" : `ticket: ${msg}\n` });
  const rest = [];
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--session" || argv[i] === "--cwd") o[argv[i].slice(2)] = argv[++i] ?? "";
    else if (argv[i] === "--owner") o.owner = true;
    else rest.push(argv[i]);
  }
  const sessionId = (o.session || env.CLAUDE_SESSION_ID || "").trim();
  if (!sessionId) return out(2, "no session id (pass --session or set CLAUDE_SESSION_ID)");
  const cwd = o.cwd ? resolve(o.cwd) : process.cwd();
  const cfg = loadTickets(cwd);
  if (!cfg) return out(1, "tickets are off or this folder has no maple.config.json");
  const serving = resolveServing(cfg, env);
  if (!serving.ok) return out(1, serving.reason === "no-token" ? "the desk for this project has no write credential (localWriteCredential in its desk.json)" : `no desk serves this project (intent folder ${serving.intentFolder ?? "none configured"})`);
  const target = { apiUrl: serving.apiUrl, tokenRef: serving.tokenRef };
  const cache = readCache(cfg.main, sessionId);
  // `app` (the board source key) goes on every ticket call, but only when the desk's health lists it (older desks have no `apps`).
  let app = null;
  let health = null;
  const dc = (method, path, body, opts) => call(target, method, ...withApp(method, path, body, app).slice(0, 2), opts);
  const save = (patch) => writeCache(cfg.main, sessionId, { ...cache, ...patch }, now);
  const ev = (kind, extra = {}) => logEvent(cfg, { sessionId, kind, ...extra }, now);
  const asError = (r) => {
    if (r.kind === "old") return out(1, "the desk does not know tickets yet (404): restart it on newer code");
    if (r.kind === "slow") return out(1, `the call timed out after ${CLI_HARD_MS / 1000} s before the desk answered (this machine is busy; the desk is not known to be down): run it again`);
    if (r.kind === "down") {
      if (!cache.desk?.silent) save({ desk: { ...cache.desk, up: false, reason: "down", checkedAt: now.toISOString() } }); // a desk that is really down stops blocking (ticket-guard)
      return out(1, "the desk is not reachable");
    }
    if (r.kind === "no-credential") return out(1, `credential "${serving.tokenRef}" is not stored (maple-secret)`);
    if (r.body?.error === "use_own_desk") return out(1, "use_own_desk: the desk says this project has its own desk, but none is registered here");
    const known = Array.isArray(r.body?.apps) ? ` (known apps: ${r.body.apps.join(", ")})` : Array.isArray(r.body?.known) ? ` (known apps: ${r.body.known.join(", ")})` : "";
    return out(1, `${r.body?.error ?? r.status}: ${r.body?.message ?? "the desk refused"}${known}`);
  };
  const bound = (t) => `#${String(t.task_ref).replace(/^#/, "")}`;
  const waitNote = (c) => (c.waiting ? `; waiting on: ${c.waiting.on} (since ${c.waiting.since})` : "");

  const [first = "show", ...args] = rest;
  const text = args.join(" ").trim();
  // The desk's own notices say `/ticket log "WAITING: <on what>"`: a log whose trimmed text starts with the wait prefix IS a wait (case-sensitive).
  const asWait = first.toLowerCase() === "log" && text.startsWith(WAITING_PREFIX.trim());
  const cmd = asWait ? "wait" : first.toLowerCase();
  const waitText = asWait ? text.slice(WAITING_PREFIX.trim().length).trim() : text;

  // The hooks read the desk state the session-start check cached. When that check failed (down, or just slow) refresh it here,
  // so one working /ticket call repairs the session: the guard, the owner-question mirror and the app key all follow the cache.
  const stale = cache.desk?.up === false && !cache.desk.silent;
  if (serving.appKey || stale) {
    health = !stale && Array.isArray(cache.desk?.apps) ? { apps: cache.desk.apps } : null;
    if (!health) {
      const h = call(target, "GET", "/v1/tickets/health", undefined, { timeoutMs: 3000, env });
      if (h.kind !== "ok") return asError(h);
      health = { apps: Array.isArray(h.body?.apps) ? h.body.apps : null };
      const sendApp = serving.appKey && health.apps?.includes(serving.appKey) ? serving.appKey : null;
      if (stale && !(serving.shared && !sendApp)) {
        cache.desk = { up: true, apiUrl: serving.apiUrl, app: h.body?.app ?? null, apps: health.apps, sendApp, ownerQueue: Number(h.body?.owner_queue) === 1, ownerOptions: Number(h.body?.owner_options) === 1, checkedAt: now.toISOString() };
        save({});
      }
    }
  }
  if (serving.appKey) {
    if (health.apps?.includes(serving.appKey)) app = serving.appKey;
    else if (serving.shared) return out(1, health.apps ? `the serving desk does not list this project (app "${serving.appKey}"); it knows: ${health.apps.join(", ") || "none"}` : "the serving desk does not support other apps yet (restart it on newer code)");
  }

  if (cmd === "show") {
    const r = dc("GET", `/v1/tickets/current?session_id=${encodeURIComponent(sessionId)}`, undefined, { timeoutMs: 3000, env });
    if (r.kind !== "ok") return cache.ticket ? out(0, `ticket (cached, desk unavailable): ${bound(cache.ticket)}${waitNote(cache)}`) : asError(r);
    const t = r.body?.ticket ?? null;
    // The desk ends a wait on a later non-WAITING log or a commit naming the task, so the cached flag can be stale either way: follow the desk
    // when it answers the wait fields (an older desk does not: then the cached flag stays as it is).
    const deskWait = typeof t?.waiting === "boolean" ? { waiting: t.waiting ? { since: t.waiting_since ?? null, on: t.waiting_on ?? "" } : null } : {};
    save({ ticket: t, ...(t ? { lastLogAt: t.lastLogAt ?? t.last_log_at ?? cache.lastLogAt, ...deskWait } : { writesSinceLog: 0, lastLogAt: null, waiting: null }) });
    return out(0, t ? `ticket: ${bound(t)} (open since ${t.opened_at}); ${cache.writesSinceLog} change(s) since the last log${waitNote({ ...cache, ...deskWait })}` : 'no ticket: bind one with /ticket T### or /ticket new "title"');
  }
  if (cmd === "done" || cmd === "unbind") {
    const r = dc("POST", "/v1/tickets/unbind", { session_id: sessionId, reason: text || "done" }, { timeoutMs: 3000, env });
    if (r.kind !== "ok") return asError(r);
    save({ ticket: null, writesSinceLog: 0, lastLogAt: null, lastNudgeAt: null, waiting: null });
    ev("unbind", { task_ref: r.body?.ticket?.task_ref ?? null });
    return out(0, r.body?.unbound ? `ticket closed: ${bound(r.body.ticket)}` : "no ticket was open");
  }
  if (cmd === "log") {
    if (!text) return out(2, `log needs text. ${USAGE}`);
    if (text.length > 1000) return out(2, "log text is limited to 1000 characters");
    const r = dc("POST", "/v1/tickets/log", { session_id: sessionId, text }, { timeoutMs: 3000, env });
    if (r.kind === "http" && r.status === 409 && r.body?.error === "no_active_ticket") {
      save({ ticket: null });
      return out(1, 'no open ticket on the desk: bind first with /ticket T### or /ticket new "title"');
    }
    if (r.kind !== "ok") return asError(r);
    save({ writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null, waiting: null });
    ev("log", { task_ref: cache.ticket?.task_ref ?? r.body?.entry?.task_ref ?? null });
    return out(0, `logged on ${r.body?.entry?.task_ref ?? cache.ticket?.task_ref ?? "the open ticket"}`);
  }
  if (cmd === "wait") {
    // A wait is a log entry whose text starts "WAITING:": the desk reads the latest entry, so the next non-WAITING log ends it (no endpoint of its own).
    if (!waitText) return out(2, `wait needs what you wait on. ${USAGE}`);
    const ownerWait = o.owner === true || OWNER_REASON.test(waitText); // --owner adds the "owner: " lead unless the reason already starts with it
    const reason = o.owner === true && !OWNER_REASON.test(waitText) ? `owner: ${waitText}` : waitText;
    if (WAITING_PREFIX.length + reason.length > 1000) return out(2, "wait text is limited to 1000 characters including the WAITING: prefix");
    const r = dc("POST", "/v1/tickets/log", { session_id: sessionId, text: WAITING_PREFIX + reason }, { timeoutMs: 3000, env });
    if (r.kind === "http" && r.status === 409 && r.body?.error === "no_active_ticket") {
      save({ ticket: null });
      return out(1, 'no open ticket on the desk: bind first with /ticket T### or /ticket new "title"');
    }
    if (r.kind !== "ok") return asError(r);
    save({ writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null, waiting: { since: now.toISOString(), on: reason } });
    const ref = r.body?.entry?.task_ref ?? cache.ticket?.task_ref ?? null;
    ev("wait", { task_ref: ref });
    if (ownerWait) return out(0, `waiting on the owner for ${ref ? `#${String(ref).replace(/^#/, "")}` : "the open ticket"}: ${reason.replace(OWNER_REASON, "")}`);
    return out(0, `waiting on ${ref ?? "the open ticket"}: ${reason}`);
  }
  if (cmd === "new") {
    if (!text) return out(2, `new needs a title. ${USAGE}`);
    const r = dc("POST", "/v1/tickets/tasks", { title: text, bind: true, session_id: sessionId }, { timeoutMs: CREATE_TIMEOUT_MS, timeoutKind: true, env });
    if (r.kind === "timeout" || r.kind === "slow") return out(1, `no answer yet for "${text}": the desk may still be creating the task. Do NOT run /ticket new again: look for the task on the board (or wait a minute) and bind it with /ticket T###`);
    if (r.kind !== "ok") return asError(r);
    const t = r.body?.ticket ?? { task_ref: r.body?.task_ref };
    save({ ticket: t, writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null, waiting: null });
    ev("new", { task_ref: r.body?.task_ref ?? null });
    return out(0, `created and bound ${r.body?.task_ref ?? bound(t)}: ${r.body?.title ?? text}`);
  }

  const ref = taskRefOf(first);
  if (!ref) return out(2, `unknown argument "${first}". ${USAGE}`);
  const r = dc("POST", "/v1/tickets", { session_id: sessionId, task_ref: ref }, { timeoutMs: 3000, env });
  if (r.kind !== "ok") return asError(r);
  const t = r.body?.ticket;
  if (!t) return out(1, "the desk answered without a ticket");
  const unchanged = r.body?.unchanged === true;
  save({ ticket: t, ...(unchanged ? {} : { writesSinceLog: 0, lastLogAt: now.toISOString(), lastNudgeAt: null, waiting: null }) });
  ev(unchanged ? "bind-unchanged" : r.body?.switched ? "switch" : "bind", { task_ref: t.task_ref });
  return out(0, unchanged ? `already on ${bound(t)}` : r.body?.switched ? `switched to ${bound(t)}${r.body?.previous?.task_ref ? ` (from ${r.body.previous.task_ref})` : ""}` : `bound to ${bound(t)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = main(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
