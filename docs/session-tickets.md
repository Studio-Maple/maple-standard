---
type: guide
title: Session tickets (/ticket + ticket hooks)
description: every session holds a ticket for a board task before it changes anything, takes a new ticket when it moves to another task, and logs what it did; the desk keeps the work log. Config keys, modes, hooks, events and the warn-to-block plan.
tags: [hooks, commands, beta, tickets, desk]
timestamp: 2026-12-10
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
| `/ticket log "what was done"` | append a progress note (1-1000 chars) to the open ticket; resets the heartbeat clock |
| `/ticket wait "<on what>"` | say this session waits on something (see Waiting); needs a non-empty reason |
| `/ticket wait --owner "<question>"` | wait on the owner: posts `WAITING: owner: <question>` (see Waiting) |
| `/ticket` | show the current ticket (and the wait, when set) |
| `/ticket done` | unbind |

After every successful call the binding is cached in `<main checkout>/.maple/tickets/<session_id>.json` (shared by every
worktree). The hooks read only that cache; nothing on the tool hot path touches the network.

## Waiting (`/ticket wait`)

A ticket whose latest work-log entry starts with `WAITING:` is in a wait state on the desk, which then sends no idle notice, push or keep-warm ping for it; any later non-`WAITING:` log entry ends it. There is no endpoint of its own: `/ticket wait "<on what>"` posts `WAITING: <on what>` through the same `POST /v1/tickets/log` as `/ticket log` (same errors, including the 409 no open ticket), and caches `waiting: {since, on}` (event `wait`). The desk's own notices say `/ticket log "WAITING: <on what>"`, so a `log` whose trimmed text starts with `WAITING:` (case-sensitive) is exactly a `wait` with the rest as the reason (same cache, event and output; an empty reason is refused with exit 2).

- **Owner waits.** The desk puts a wait into the owner's queue only when the text after `WAITING:` starts with `owner` (case-insensitive). A wait on the owner therefore starts with `owner:`: use `/ticket wait --owner "<question>"`, which posts `WAITING: owner: <question>` and prints `waiting on the owner for #T###: <question>`. A reason that already starts with `owner:` needs no flag and is not prefixed twice. The board task still needs its why/ask.
- **The desk's answer.** `GET /v1/tickets/current` returns three fields on the bound ticket: `waiting` (boolean), `waiting_on` (the text after `WAITING:`) and `waiting_since` (ISO time). The desk ends a wait on a later non-`WAITING:` log or on a commit that names the task, so the local flag can be stale either way: `/ticket` show copies the desk's answer into the cache (`waiting: true` -> `{since, on}`, `false` -> cleared; fields absent on an older desk -> the cached flag stays). The cache follows the desk at the next show; no hot path (PreToolUse, Stop) calls the desk for it, and SessionStart reads only `/health`.
- **Rule:** a wait says on what; an owner wait still needs the board task's why/ask. The CLI only refuses an empty reason and does not judge quality.
- **Locally**, while `waiting` is set the progress heartbeat and the Stop "log what you did" block stay quiet (a waiting session has nothing to log). It ends on `/ticket log`, `/ticket done`, a new bind (a switch or `new`; binding the same task again keeps it) or the first bound write the ticket guard allows. That write only clears the local cache so nudges resume: the plugin posts nothing, and the desk-side wait ends at the next real `/ticket log`.
- `/ticket` show appends `waiting on: <text> (since <iso>)`.

## Config (`maple.config.json`)

```json
"maplework": { "tickets": "warn", "heartbeatMinutes": 50, "writeTokenRef": "<Credential Manager target of the desk WRITE token>" }
```

- `tickets`: `off` | `warn` (default) | `block`. Absent block = `warn`.
- `heartbeatMinutes`: whole minutes, default 50 (D097): the progress heartbeat threshold below.
- `writeTokenRef`: optional, only for a project with its own desk (overrides that desk's `localWriteCredential`). Never read by the
  hooks: the desk client runs through `maple-secret run --env MAPLELENS_WRITE_TOKEN=<ref>` and reads only that env var.
  A consuming project without its own desk sets nothing.

## Which desk serves a project

Files only (no network), `resolveServing` in `scripts/tickets/lib.mjs`, over the `kind: local` loopback entries of
`%LOCALAPPDATA%MapleLensdesks.json` (`MAPLE_DESKS_JSON` overrides):

1. **Own desk.** A registry entry rooted at the project's main checkout (parent of the git common dir, so worktrees resolve) wins.
   Token ref: `maplework.writeTokenRef`, else that desk's `.maplelens/desk.json` `localWriteCredential`.
2. **Shared desk.** Else the first desk whose `desk.json` `floor.sources[]` lists the project: same intent folder (`docs.intentRepo` +
   `docs.intentFolder` via `resolveIntent`), or the source's `projectDir` is the project, or the source app key equals the intent folder
   name. A source that has its own `api` has its own desk and is skipped. Token ref: that desk's `localWriteCredential`.
3. **None.** Hooks are silent (no nag; nothing blocks). `/ticket` prints `no desk serves this project (intent folder X)`.
   A serving desk with no write credential is treated the same, with the CLI naming the missing `localWriteCredential`.

**`app`.** The source key (lowercase letters and digits, e.g. `smartmemorial`) goes on every ticket call: `?app=` on GETs, an `app` body field
on POSTs (bind, new, log, done, wait, unwait, current). It is sent only when `GET /v1/tickets/health` lists it in `apps` (SessionStart caches
`apps` and the key it will send as `sendApp`; the CLI asks health when there is no cache). A shared desk whose health has no `apps` (older) or
does not list the key: hooks silent (the cache marks the desk `silent`), the CLI prints "does not support other apps yet" / "does not list this
project". A project's own desk sends its `app` the same way, and none when health has no `apps` (no `app` = the desk's own source). Desk errors:
400 `unknown_app` (known keys printed), `wrong_app` and `use_own_desk` are printed by the CLI; hooks fail open silently.

## Hooks

- **SessionStart** (`hooks/tickets.mjs`): health check (1.5 s desk request, 10 s whole call), caches up/down/slow, injects which desk and "Bind a ticket before
  changing anything: /ticket T### or /ticket new "title"". Desk down, too old (404 on `/v1/tickets/*`) or credential not stored:
  a loud `systemMessage`, never a block. No desk serving the project: silent. A resumed session keeps its ticket.
- **PreToolUse** (`hooks/guards/ticket-guard.mjs`, inside the D065 dispatcher): Edit / Write / MultiEdit / NotebookEdit and
  a shell `git commit` (Bash, PowerShell, MCP shells, through the shared shell parser: `echo git commit` is not a commit).
  No cached ticket: `warn` allows with a warning, `block` denies with "Bind this session to a board task first". Writes under
  `.maple/` are always allowed so binding is never blocked. Each allowed write on a ticket adds to `writesSinceLog`.
  A cached "desk unavailable" turns block into warn.
- **Stop**: a bound session with `writesSinceLog > 0` is blocked once ("Log what you did on your ticket: /ticket log ...");
  `stop_hook_active` or `warn` mode = `systemMessage` only.
- **SessionEnd**: best-effort unbind (1.5 s).

## Progress heartbeat (D097)

A session holding a ticket must log at least every 50 min so the board never shows a stale status. The cache stores `lastLogAt`
(set on bind, switch, `new` and every `/ticket log`; `/ticket` show prefers the desk's `last_log_at` when it returns one; a cache
from before the upgrade falls back to the ticket's `opened_at`). `hooks/tickets.mjs` checks it on **PostToolUse** and
**UserPromptSubmit**, from the cache only, no network: when `now - lastLogAt >= heartbeatMinutes` it emits `systemMessage` +
`additionalContext` "Ticket #T... has had no progress log for N min. Log one now: /ticket log "<what you did, what's next>"",
at most once per 10 min per session (`lastNudgeAt` in the cache). Stop is not used: its existing "log before stopping" check covers
the end of a turn, and a turn-end nudge would reach the owner, not the model. Event `heartbeat-nudge`. The PostToolUse entry has no
matcher, so this is one small node process per tool call.

## Owner-question mirror (D097)

When a session asks the owner something, the question lands in the board's owner queue and the task shows it waits on the owner.
Hook entries on `AskUserQuestion` only. Desk routes (snake_case JSON, write token, loopback, through client.mjs):

- PreToolUse: `POST /v1/tickets/wait` `{session_id, text, kind: "question"}`, `text` = the first question, one line, at most 192 chars.
- PostToolUse: `POST /v1/tickets/unwait` `{session_id}` (only after a wait that reached, or may have reached, the desk).
- Skipped without a call when the session holds no ticket, or when SessionStart's health answer lacked `owner_queue: 1` (older desk).
- Hard cap 1.5 s for the whole call (secret wrapper start included); any 4xx / 5xx / timeout / network error fails open.
  Events `owner-wait` and `owner-unwait` carry a `verdict` (`waiting`, `cleared`, `old`, `down`, `slow`, `http`, `no-desk`, `no-credential`).
- Options (when SessionStart's health answer had `owner_options: 1`, cached as `ownerOptions`): `options: [{label, description?, recommended?}]` from the first question's options. A trailing " (Recommended)" is stripped from the label and sets `recommended: true`; labels 1-60 chars, unique ignoring case; description truncated to 300; 2-4 entries, and fewer than 2 valid ones means no `options`. A desk that did not advertise `owner_options` never receives them. On a 400 (e.g. `secret_in_detail`) the wait is retried once without options inside the same 1.5 s cap, then fails open as before.
- Never sent: the answers. Only the question text and its option labels/descriptions.

## Desk headless runs (MAPLE_DESK_RUN)

The desk sets `MAPLE_DESK_RUN=1` on its floor-lane headless runs (the desk side is built elsewhere; mission and advisor runs are not marked). With it set, the hook dispatcher `hooks/run-latest.mjs` exits 0 with no output for every hook under `hooks/` except the safety ones: `hooks/guard.mjs`, anything under `hooks/guards/`, and `hooks/scrub-secrets.mjs`. So such a run writes no session-start, stop, heartbeat or ticket rows, while the PreToolUse guard and the secret scrub still run. Scripts under `scripts/` are never skipped.

## Events

`.maple/ticket-events.jsonl` (main checkout): `pretool` (verdict `warned` | `blocked` | `desk-unavailable`), `session-start`
(desk `up` | `down` | `slow` | `old` | `none-serves` | `no-app-support` | `unknown-app` | `no-credential`), `stop`, `session-end`, `heartbeat-nudge`, `owner-wait`, `owner-unwait`, and the CLI's `bind`,
`switch`, `new`, `log`, `wait`, `unbind`.

## Warn to block plan

Ship at `warn`. After a few days count `pretool` `warned` events per session in the events file: when unbound edits are rare
and the desk was `up`, set `"tickets": "block"`. `slow` means the plugin's own call cap fired on a busy machine before the desk answered: it is not "down", block mode stays armed, and `/ticket` (45 s cap) binds and refreshes the cached desk state. `block` is per project and reversible in one line. A desk that is down,
unknown or not serving the project never blocks, in any mode.
