// Session tickets guard (docs/session-tickets.md): a session needs a ticket for a board task before it changes anything.
// Runs inside the PreToolUse dispatcher (D065), so it adds no process of its own. LOCAL cache only: no network, no git spawn.
// Gated tools: Edit / Write / MultiEdit / NotebookEdit, and a shell `git commit` (Bash, PowerShell, MCP shells). Writes under
// the main checkout's .maple/ are always allowed (the cache itself, events, reminders), as is everything else a session does.
// Mode (maple.config.json maplework.tickets): off | warn (default: allow + warning) | block (deny). A desk that is down or
// not configured never blocks. Fail-open: any error is the dispatcher's "allowed" warning.
import { resolve } from "node:path";
import { BIND_HINT, isUnder, loadTickets, logEvent, readCache, resolveServing, writeCache } from "../../scripts/tickets/lib.mjs";
import { gitInfo } from "./shell.mjs";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

function isCommit(ctx) {
  if (ctx.tool !== "Bash" && ctx.tool !== "PowerShell") return false;
  return ctx.segments().some((seg) => gitInfo(seg)?.sub === "commit");
}

export function check(ctx, deps = {}) {
  const isWrite = WRITE_TOOLS.has(ctx.tool);
  if (!isWrite && !(ctx.command && isCommit(ctx))) return null;
  const sessionId = typeof ctx.payload?.session_id === "string" ? ctx.payload.session_id : "";
  if (!sessionId) return null;
  const cfg = loadTickets(ctx.cwd);
  if (!cfg || !(deps.serving ?? resolveServing)(cfg).ok) return null; // not a ticketed project, or no desk serves it: silent
  if (isWrite) {
    const target = ctx.input?.file_path ?? ctx.input?.notebook_path;
    if (typeof target === "string" && target) {
      const abs = resolve(ctx.cwd, target);
      if (isUnder(abs, resolve(cfg.main, ".maple")) || isUnder(abs, resolve(cfg.top, ".maple"))) return null;
    }
  }
  const now = deps.now ? deps.now() : new Date();
  const cache = readCache(cfg.main, sessionId);
  if (cache.desk?.silent) return null; // the serving desk cannot take this project's app (older desk / unknown app): silent
  const what = isWrite ? ctx.tool : "git commit";
  if (cache.ticket?.task_ref) {
    cache.writesSinceLog += 1;
    cache.waiting = null; // a bound write ends the local wait state (the desk-side one ends at the next real /ticket log)
    try {
      writeCache(cfg.main, sessionId, cache, now);
    } catch {
      /* the count is best effort */
    }
    return null;
  }
  // "slow" = the session-start health check hit our own spawn cap on a busy machine: the desk is not known to be down, so
  // block mode still applies. The session binds with /ticket (which waits long enough); a desk that is really down is then
  // recorded as "down" by the CLI and stops blocking.
  const deskDown = cache.desk && cache.desk.up === false && cache.desk.reason !== "slow";
  const block = cfg.mode === "block" && !deskDown;
  logEvent(cfg, { sessionId, kind: "pretool", tool: what, verdict: deskDown ? "desk-unavailable" : block ? "blocked" : "warned", mode: cfg.mode }, now);
  if (block) return { deny: `BLOCKED (ticket-guard): ${what} without a ticket. ${BIND_HINT}` };
  if (deskDown) return { warn: `tickets: no ticket for this session and the desk is unavailable (${cache.desk.reason ?? "down"}); not blocking. ${BIND_HINT}`, notice: true };
  return { warn: `tickets (warn mode): ${what} without a ticket. ${BIND_HINT}`, notice: true };
}
