#!/usr/bin/env node
// Stop hook for a Telegram bridge folder: if the session never sent its "bridge up" ping, block ONCE per session
// with a reminder (never loops: stop_hook_active or a per-session marker ends it). Inert without ./bridge.json. Fail open.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasPing, loadBridge, pingInstruction, ownerChatId } from "./lib.mjs";

const markerPath = (sid) => join(tmpdir(), `maple-bridge-ping-${String(sid).replace(/[^A-Za-z0-9_-]/g, "_")}.marker`);

/** Core: returns { decision: "block", reason } or null. `deps.marker` overrides the marker dir (tests). */
export function run(input, env = process.env, deps = {}) {
  const cfg = loadBridge(env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd());
  if (!cfg || input?.stop_hook_active) return null;
  const sid = input?.session_id;
  if (!sid) return null;
  const marker = deps.marker || markerPath(sid);
  if (existsSync(marker)) return null;
  let text = "";
  try { text = readFileSync(input.transcript_path, "utf8"); } catch { return null; }
  if (hasPing(text, cfg)) return null;
  try { writeFileSync(marker, new Date().toISOString()); } catch { return null; } // cannot guarantee once-only: do not block
  const chatId = cfg.ping?.tool === "SendMessage" ? null : ownerChatId(cfg);
  return { decision: "block", reason: `Bridge ping missing. ${pingInstruction(cfg, chatId)} Do it now, then continue.` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let raw = "";
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    try {
      const out = run(JSON.parse(raw));
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* fail open */ }
    process.exit(0);
  });
}
