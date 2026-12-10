#!/usr/bin/env node
// The ONE PreToolUse hook of the maple-standard plugin (D065). Claude Code spawns it once per matching
// tool call; it loads only the guard modules relevant to that tool (lazy dynamic import), runs them
// in-process, and the first deny wins. No guard spawns a child process unless its own trigger matched
// (git is only asked about for `git worktree add` / `git push` / an active loop cycle).
//
//   Bash | PowerShell   loop-budget, hook-bypass, credentials, credential store (D085), session inbox keys/pipes (#T48), secret printing, worktree placement, prod-migration approval, deploy gate, AWS log-read cost (ask), shell guards
//                       (linked node_modules installs/deletes, cwd / push / clean / dependency-install freshness)
//   Read | Grep | Glob  loop-budget, credential paths, session inbox (#T48)
//   Write | Edit | MultiEdit | NotebookEdit   loop-budget, write scope (stay inside the project repo), secrets in written text, dependency versions (D064), prod-migration approval, deploy-gate state / ask files
//   mcp__*              loop-budget, MCP surface (D082), mutating Supabase MCP tools
//   mcp__*__PowerShell | run_in_terminal   MCP shells: the MCP surface guard, then every shell guard above (as PowerShell)
//
// Session tickets (docs/session-tickets.md): ticket-guard runs last for file writes and, in every shell, only when the command is a `git commit`.
//
// Every call also ends with chapter-guard (D092): the once-per-crossing 380K-context nudge, folded in here so it costs no
// process of its own (never a deny; no git).
//
// Output contract: deny = reason on stderr + exit 2; ask = permissionDecision JSON on stdout (exit 0);
// warnings ride along as additionalContext. Malformed input and guard bugs fail OPEN, except the
// deploy and prod-migration guards, which fail CLOSED for deploy- / migration-shaped commands (internal error or its own deadline).
import { readFileSync, writeSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseShell } from "./guards/shell.mjs";
import { projectConfig } from "./guards/project.mjs";

const DEADLINE_MS = 12_000; // below the hook's own timeout (hooks.json), so we answer instead of being killed

const SHELL_GUARDS = ["loop-budget-guard", "hook-bypass", "deny-credential-paths", "credential-store-guard", "session-inbox-guard", "secret-shell-guard", "worktree-guard", "prod-migration-guard", "deploy-guard", "aws-log-cost-guard", "write-scope-guard", "ledger-guard", "link-guard", "bash-guard", "ticket-guard"];

// MCP servers that run shell commands (Windows-MCP PowerShell, the desktop app's terminal). Without this
// they bypass every shell guard and the credential rule (D082/D085).
export const MCP_SHELL = /^mcp__.+__(PowerShell|run_in_terminal)$/;

/** The tool a guard should see: an MCP shell is judged exactly like the PowerShell tool. */
export function effectiveTool(tool) {
  return typeof tool === "string" && MCP_SHELL.test(tool) ? "PowerShell" : tool;
}

/** Which guard modules a tool call needs, in run order. `rawTool` is the name before effectiveTool(). */
export function planFor(tool, hasCommand, rawTool = tool) {
  if (rawTool !== tool) return hasCommand ? ["mcp-surface-guard", ...SHELL_GUARDS] : ["mcp-surface-guard"];
  if (tool === "Bash" || tool === "PowerShell") return hasCommand ? SHELL_GUARDS : [];
  if (tool === "Read" || tool === "Grep" || tool === "Glob") return ["loop-budget-guard", "deny-credential-paths", "session-inbox-guard"];
  if (tool === "Write" || tool === "Edit" || tool === "MultiEdit" || tool === "NotebookEdit") return ["loop-budget-guard", "write-scope-guard", "session-inbox-guard", "secret-write-guard", "dep-version-guard", "prod-migration-guard", "deploy-guard", "ledger-guard", "ticket-guard"];
  if (typeof tool === "string" && tool.startsWith("mcp__")) return ["loop-budget-guard", "mcp-surface-guard", "mcp-guard"];
  return [];
}

export function buildContext(payload) {
  const rawTool = payload?.tool_name || "";
  const tool = effectiveTool(rawTool);
  const input = payload?.tool_input ?? payload?.input ?? {};
  const cwd = payload?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const shell = tool === "PowerShell" ? "powershell" : "bash";
  const command = typeof input.command === "string" ? input.command : "";
  let segs;
  let conf;
  return {
    payload, tool, rawTool, input, cwd, shell, command,
    segments: () => (segs ??= parseShell(command, shell)),
    config: () => (conf ??= projectConfig(cwd)),
  };
}

/** Run the guards for one call. @returns {{ deny?: string, ask?: string, warns: string[] }} */
export async function evaluate(payload) {
  const ctx = buildContext(payload);
  const out = { warns: [], notices: [] };
  const loaded = {}; // guard modules imported so far, for the fail-closed fallbacks
  let timer;
  const deadline = new Promise((resolveDeadline) => {
    timer = setTimeout(() => resolveDeadline("deadline"), DEADLINE_MS);
    timer.unref?.();
  });
  const run = async () => {
    for (const name of [...planFor(ctx.tool, Boolean(ctx.command), ctx.rawTool), "chapter-guard"]) {
      let mod;
      try {
        mod = await import(`./guards/${name}.mjs`);
        loaded[name] = mod;
        const r = await mod.check(ctx);
        if (!r) continue;
        if (r.deny) { out.deny = r.deny; return; }
        if (r.ask && !out.ask) out.ask = r.ask;
        if (r.warn) out.warns.push(r.warn);
        if (r.warn && r.notice) out.notices.push(r.warn);
      } catch (err) {
        const why = `internal error in ${name} (${err instanceof Error ? err.message : err})`;
        const closed = mod?.failClosed?.(ctx, why);
        if (closed?.deny) { out.deny = closed.deny; return; }
        out.warns.push(`${name}: ${why}; allowed`);
      }
    }
  };
  const winner = await Promise.race([run().then(() => "done"), deadline]);
  clearTimeout(timer);
  if (winner === "deadline" && !out.deny) {
    for (const name of ["mcp-surface-guard", "prod-migration-guard", "deploy-guard"]) {
      const mod = (loaded[name] ??= await import(`./guards/${name}.mjs`));
      const closed = mod.failClosed?.(ctx, "the guard hit its internal deadline");
      if (closed?.deny) { out.deny = closed.deny; break; }
    }
    if (!out.deny) out.warns.push("guard: internal deadline reached; allowed");
  }
  return out;
}

function emit(fd, text) {
  try { writeSync(fd, text); } catch { /* closed pipe: nothing useful left to do */ }
}

/** Fail-open trace for a payload that does not parse (#T27): one stderr line, and one ticket event when the project has tickets on. Never throws. */
export async function recordPayloadError(err, cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  const why = err instanceof Error ? err.message : String(err);
  emit(2, `guard: PreToolUse payload did not parse (${why}); allowed
`);
  try {
    const { loadTickets, logEvent } = await import("../scripts/tickets/lib.mjs");
    const cfg = loadTickets(cwd);
    if (cfg) logEvent(cfg, { sessionId: "", kind: "pretool", verdict: "payload-error", error: why.slice(0, 200) });
  } catch {
    /* tracing is best effort; the hook still fails open */
  }
}

async function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (err) {
    await recordPayloadError(err);
    return 0; // unparseable input must never break tool routing
  }
  const res = await evaluate(payload);
  if (res.deny) {
    emit(2, `${res.deny}\n`);
    return 2;
  }
  if (res.warns.length) emit(2, `${res.warns.join("\n")}\n`);
  const hso = { hookEventName: "PreToolUse" };
  if (res.ask) { hso.permissionDecision = "ask"; hso.permissionDecisionReason = res.ask; }
  if (res.warns.length) hso.additionalContext = res.warns.join("\n");
  if (res.ask || res.warns.length) emit(1, JSON.stringify({ ...(res.notices.length ? { systemMessage: res.notices.join("\n") } : {}), hookSpecificOutput: hso }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), () => process.exit(0));
}
