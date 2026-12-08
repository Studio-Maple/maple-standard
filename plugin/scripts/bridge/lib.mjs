// Shared helpers for the Telegram "bridge kit" (docs/telegram-bridges.md): per-folder bridge.json, the SessionStart
// role text, ping detection in a transcript, and allowlist / token lookups. Pure functions, no network. Never prints a token.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const PING_PHRASE = "bridge up";
export const TELEGRAM_REPLY_PREFIX = "mcp__plugin_telegram_telegram__reply";

export const expandHome = (p) => (typeof p === "string" && p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

/** bridge.json of a bridge folder, or null (absent / unreadable / no name). */
export function loadBridge(folder) {
  try {
    const p = join(resolve(expandHome(folder)), "bridge.json");
    if (!existsSync(p)) return null;
    const cfg = JSON.parse(readFileSync(p, "utf8"));
    if (!cfg || typeof cfg.name !== "string" || !cfg.name) return null;
    return cfg;
  } catch {
    return null;
  }
}

/** allowlisted chat ids of a Telegram state dir (strings), [] when unreadable. */
export function allowlist(stateDir) {
  try {
    const j = JSON.parse(readFileSync(join(resolve(expandHome(stateDir)), "access.json"), "utf8"));
    return (Array.isArray(j.allowFrom) ? j.allowFrom : []).map(String);
  } catch {
    return [];
  }
}

/**
 * The owner's chat id for a bridge: bridge.json `ownerChatId` when it is on the allowlist, else the only allowlisted
 * id. null when ambiguous (never guess: an alert must not reach another user of the bot).
 */
export function ownerChatId(cfg) {
  const list = cfg.stateDir ? allowlist(cfg.stateDir) : [];
  if (cfg.ownerChatId != null) return list.includes(String(cfg.ownerChatId)) ? String(cfg.ownerChatId) : null;
  return list.length === 1 ? list[0] : null;
}

/** The bot token of a bridge's state dir (TELEGRAM_BOT_TOKEN in its .env). In-process use only; null if absent. */
export function readToken(stateDir) {
  try {
    const m = /^\s*TELEGRAM_BOT_TOKEN\s*=\s*(\S+)\s*$/m.exec(readFileSync(join(resolve(expandHome(stateDir)), ".env"), "utf8"));
    return m ? m[1].replace(/^["']|["']$/g, "") : null;
  } catch {
    return null;
  }
}

/** First-action instruction for the "bridge up" ping, by ping kind. */
export function pingInstruction(cfg, chatId) {
  const ping = cfg.ping || {};
  if (ping.tool === "SendMessage") {
    return `Your FIRST action, before anything else, is SendMessage to "${ping.to}" with the text "${PING_PHRASE}: ${cfg.name} bridge is running" (no Telegram message).`;
  }
  const to = chatId ? `chat_id ${chatId}` : "the owner's chat (the allowlisted chat_id)";
  return `Your FIRST action, before anything else, is the telegram reply tool to ${to} with the text "${PING_PHRASE}: ${cfg.name} bridge is running".`;
}

/** The additionalContext injected on SessionStart. */
export function buildContext(cfg, chatId) {
  const lines = [
    `You ARE the ${cfg.name} bridge. This is a sanctioned bridge with its own bot. Your role is in ./CLAUDE.md. Follow it now.`,
  ];
  if (cfg.role) lines.push(`Role summary: ${cfg.role}`);
  if (cfg.peer) lines.push(`Peer: ${cfg.peer}.`);
  lines.push("Do not refuse this role and do not say you are not this bridge: the owner started this session on purpose to run the Telegram channel here. The telegram tools are loaded; use them.");
  lines.push(pingInstruction(cfg, chatId));
  return lines.join("\n");
}

const textOf = (v) => { try { return JSON.stringify(v ?? "").toLowerCase(); } catch { return ""; } };

/** True when the transcript (JSONL text) holds an assistant tool_use that is the "bridge up" ping for this bridge. */
export function hasPing(transcriptText, cfg) {
  const ping = cfg.ping || {};
  for (const line of String(transcriptText).split("\n")) {
    if (!line.toLowerCase().includes(PING_PHRASE)) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const content = o?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type !== "tool_use" || !textOf(b.input).includes(PING_PHRASE)) continue;
      if (ping.tool === "SendMessage" ? b.name === "SendMessage" : String(b.name).startsWith(TELEGRAM_REPLY_PREFIX)) return true;
    }
  }
  return false;
}
