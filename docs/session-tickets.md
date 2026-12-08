---
type: guide
title: Session tickets (/ticket + ticket hooks)
description: every session holds a ticket for a board task before it changes anything, takes a new ticket when it moves to another task, and logs what it did; the desk keeps the work log. Config keys, modes, hooks, events and the warn-to-block plan.
tags: [hooks, commands, beta, tickets, desk]
timestamp: 2026-12-08
audience: the owner and anyone enabling it in a project, or reading its events to decide when to move from warn to block
authoritative_for: [the /ticket command, the maplework config block, the ticket guard and hooks, the ticket cache and events, the desk client]
code: [plugin/commands/ticket.md, plugin/scripts/tickets/cli.mjs, plugin/scripts/tickets/client.mjs, plugin/scripts/tickets/lib.mjs, plugin/hooks/tickets.mjs, plugin/hooks/guards/ticket-guard.mjs, plugin/hooks/guard.mjs, plugin/hooks/hooks.json, plugin/scripts/hooks/tickets.test.mjs]
---
# Session tickets

> **Status:** beta, default `warn`. Owner-approved 2026-12-08 ([[decisions]] D094). Same pattern as [[heartbeat]] and
> [[proactivity]]: fail-open, events as JSONL under `.maple/`.

## Idea

A production line: a session needs a ticket for a board task to work, takes a new ticket each time it moves to a
different task, and reports what it did. No task and no role is exempt (a pm or lead session binds like any other).
The consuming project's desk (a local MapleLens runner) owns the tickets and an append-only work log per task; this
plugin is the session side. The desk contract (routes, errors, which desk a repo maps to) is the desk's own spec.

## Use

| command | does |
|---|---|
| `/ticket T913` | bind to that task (or switch to it; same task again is a no-op) |
| `/ticket new "title"` | create a task from the title and bind |
| `/ticket log "what was done"` | append a progress note (1-1000 chars) to the open ticket |
| `/ticket` | show the current ticket |
| `/ticket done` | unbind |

After every successful call the binding is cached in `<main checkout>/.maple/tickets/<session_id>.json` (shared by every
worktree). The hooks read only that cache; nothing on the tool hot path touches the network.

## Config (`maple.config.json`)

```json
"maplework": { "tickets": "warn", "writeTokenRef": "<Credential Manager target of the desk WRITE token>" }
```

- `tickets`: `off` | `warn` (default) | `block`. Absent block = `warn`.
- `writeTokenRef`: never read by the hooks. The desk client runs through `maple-secret run --env MAPLELENS_WRITE_TOKEN=<ref>`
  and reads only that env var. **No ref = "desk not configured"**: SessionStart says so loudly, nothing blocks.
- The desk is found from the repo (parent of the git common dir, so worktrees resolve) against the `kind: local`
  entries of `%LOCALAPPDATA%\MapleLens\desks.json` (`MAPLE_DESKS_JSON` overrides); only a loopback `apiUrl` is used.

## Hooks

- **SessionStart** (`hooks/tickets.mjs`): health check (1.5 s), caches up/down, injects which desk and "Bind a ticket before
  changing anything: /ticket T### or /ticket new "title"". Desk down, too old (404 on `/v1/tickets/*`), no desk,
  credential missing or unconfigured: a loud `systemMessage`, never a block. A resumed session keeps its ticket.
- **PreToolUse** (`hooks/guards/ticket-guard.mjs`, inside the D065 dispatcher): Edit / Write / MultiEdit / NotebookEdit and
  a shell `git commit` (Bash, PowerShell, MCP shells, through the shared shell parser: `echo git commit` is not a commit).
  No cached ticket: `warn` allows with a warning, `block` denies with "Bind this session to a board task first". Writes under
  `.maple/` are always allowed so binding is never blocked. Each allowed write on a ticket adds to `writesSinceLog`.
  A cached "desk unavailable" turns block into warn.
- **Stop**: a bound session with `writesSinceLog > 0` is blocked once ("Log what you did on your ticket: /ticket log ...");
  `stop_hook_active` or `warn` mode = `systemMessage` only.
- **SessionEnd**: best-effort unbind (1.5 s).

## Events

`.maple/ticket-events.jsonl` (main checkout): `pretool` (verdict `warned` | `blocked` | `desk-unavailable`), `session-start`
(desk `up` | `down` | `old` | `no-desk` | `unconfigured` | `no-credential`), `stop`, `session-end`, and the CLI's `bind`,
`switch`, `new`, `log`, `unbind`.

## Warn to block plan

Ship at `warn`. After a few days count `pretool` `warned` events per session in the events file: when unbound edits are rare
and the desk was `up`, set `"tickets": "block"`. `block` is per project and reversible in one line. A desk that is down
or unconfigured never blocks, in any mode.
