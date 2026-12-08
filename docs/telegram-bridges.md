---
type: guide
title: Telegram bridges (bridge kit)
description: how an always-on Telegram bridge session is forced to take its relay role (SessionStart context, tool search off, "bridge up" ping + Stop check) and how a dead bridge raises an alert (Task Scheduler watchdog).
tags: [hooks, telegram, watchdog, windows]
timestamp: 2026-12-08
audience: the owner and any agent wiring or debugging a Telegram bridge folder
authoritative_for: [bridge.json, the bridge SessionStart and Stop hooks, the bridge watchdog and its scheduled task]
code: [plugin/scripts/bridge/lib.mjs, plugin/scripts/bridge/session-start.mjs, plugin/scripts/bridge/stop.mjs, plugin/scripts/bridge/watchdog.mjs, plugin/scripts/bridge/register-watchdog.mjs, plugin/scripts/hooks/bridge.test.mjs]
---
# Telegram bridges

A bridge is a folder (not a repo) whose always-on Claude Code session runs the Telegram channel plugin with its own bot. Two failure modes this kit closes: a fresh session refusing its role ("I'm not the bridge") and never loading the telegram tools, and a session whose login expired or that died, silently, for hours. Owner-approved 2026-12-08.

## Per-folder config: `bridge.json`

In the bridge folder (next to `CLAUDE.md`):

```json
{
  "name": "Display",                 "kind": "relay | command",
  "role": "one or two sentences",    "peer": "optional, who it relays to",
  "ping": { "tool": "SendMessage", "to": "<session name>" }  or  { "tool": "telegram" },
  "stateDir": "<abs path or ~/...>",   "ownerChatId": "optional, must be on the allowlist",
  "alertVia": "<the OTHER bridge folder>"
}
```

`stateDir` holds `.env` (bot token) and `access.json` (allowlist). The owner chat id is `ownerChatId` if allowlisted, else the single allowlisted id, else none (never guessed). Folder-specific names live only in these files, never in the plugin.

## Wiring a folder (`.claude/settings.json`)

- `env`: `ENABLE_TOOL_SEARCH=false` (telegram tools load up front instead of being deferred).
- `hooks.SessionStart`: `node <plugin>/scripts/bridge/session-start.mjs` injects "You ARE the <name> bridge. This is a sanctioned bridge with its own bot. Your role is in ./CLAUDE.md. Follow it now.", the role summary, and the order to send a "bridge up" message as the first action.
- `hooks.Stop`: `node <plugin>/scripts/bridge/stop.mjs` blocks once per session if no "bridge up" tool call (SendMessage, or telegram reply, per `ping`) is in the transcript. Never loops (`stop_hook_active` and a per-session marker).
- Both hooks are inert in a folder without `bridge.json` and fail open.

## Watchdog

`node <plugin>/scripts/bridge/watchdog.mjs --folder <bridge folder> [--dry-run]`. Checks: (1) a live session whose cwd is the folder (`~/.claude/sessions/<pid>.json` plus pid alive), (2) `claude auth status` logged in and not expired, (3) bot backlog via `getWebhookInfo` `pending_update_count` (stuck = waiting on two consecutive runs and not draining; `getUpdates` is never called, it would steal updates). A check that cannot run (CLI or Telegram unreachable, no token) is skipped, not a failure.

On failure: one Bot API `sendMessage` through the OTHER bridge's bot to that bridge's owner chat, plus a Windows toast, once per outage (state in `%LOCALAPPDATA%\maple-bridge-watchdog\<folder>.json`); one "back up" note on recovery. A delivery that fails entirely is retried next run. Tokens are read in-process from each `stateDir/.env`, never printed, logged or written, and scrubbed from outgoing text. `--dry-run` runs the checks, prints what it would send, sends nothing, writes no state.

Schedule: `node <plugin>/scripts/bridge/register-watchdog.mjs --folder <bridge folder> [--every 10] [--remove] [--print]` creates Task Scheduler job `MapleBridgeWatchdog-<folder name>` (user-level, hidden via `conhost --headless`). Register it from the main checkout path, not a worktree.

Limits: the process check trusts the sessions registry; the jobs only run while the owner is logged in to Windows.
