#!/usr/bin/env node
// SessionStart hook for a Telegram bridge folder (docs/telegram-bridges.md). Reads ./bridge.json (cwd of the session,
// or CLAUDE_PROJECT_DIR) and injects the "You ARE the <name> bridge" context + the first-action "bridge up" ping order.
// Inert (prints nothing, exit 0) in any folder without a bridge.json. Fail open.
import { fileURLToPath } from "node:url";
import { buildContext, loadBridge, ownerChatId } from "./lib.mjs";

/** Core: returns the hook JSON object or null. */
export function run(input, env = process.env) {
  const cfg = loadBridge(env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd());
  if (!cfg) return null;
  const chatId = cfg.ping?.tool === "SendMessage" ? null : ownerChatId(cfg);
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: buildContext(cfg, chatId) } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    try {
      let input = {};
      try { input = JSON.parse(raw); } catch { /* no input */ }
      const out = run(input);
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* fail open */ }
    process.exit(0);
  });
}
