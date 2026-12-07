---
type: guide
title: Proactivity beta (/repeated, /syscheck, postpone guard)
description: opt-in beta that makes sessions act instead of defer - the owner-only /repeated and /syscheck commands that suggest one deterministic CI check, and the postpone-guard Stop hook with a shared reminders store delivered when due.
tags: [hooks, commands, beta, reminders]
timestamp: 2026-12-07
audience: the owner and anyone enabling it in a project, or reading its events to judge whether it earns a place
authoritative_for: [the /repeated and /syscheck commands, the corrections log, the proactivity config block, the postpone-guard hook, reminder format and delivery, the reminders CLI and the board hook-out]
code: [plugin/commands/repeated.md, plugin/commands/syscheck.md, plugin/scripts/corrections/log.mjs, plugin/hooks/proactivity.mjs, plugin/hooks/reminder-delivery.mjs, plugin/hooks/hooks.json, plugin/scripts/reminders/store.mjs, plugin/scripts/reminders/cli.mjs, plugin/scripts/reminders/board.mjs, plugin/scripts/hooks/proactivity.test.mjs, plugin/scripts/hooks/corrections.test.mjs]
---
# Proactivity beta

> **Status:** beta, opt-in. Owner-approved 2026-12-07 ([[decisions]] D089); **review about 2026-12-14 (one week)** with
> event counts. Same pattern as [[claimed-green]]: inert without a config key, fail-open, events as JSONL under `.maple/`.

Three parts: **A** `/repeated`, **B** `/syscheck` (both owner-only commands), **C** the postpone guard.

## A. /repeated and B. /syscheck

Both are `disable-model-invocation: true` commands: only the owner can start them, the model cannot trigger them.
`/repeated` is for a problem that keeps coming back despite being discussed; `/syscheck <what>` is for "make this a
systematic check in future CI". The command tells the session to:

1. identify the problem (`/repeated`: the conversation, `.maple/corrections.jsonl`, `decisions.md`/`gaps.md`/`tasks.md`;
   `/syscheck`: restate the owner's expectation);
2. for `/repeated`, say in 1-2 lines why the existing rule did not stick;
3. **suggest, not write,** ONE deterministic check: type (unit test, flow, lint rule, hook, gate step), CI tier
   (fast/gate/heavy/flows), file location, the exact assertion, and the proof (red on the bad case, green on the fixed one);
4. log it with the helper, then **ask the owner to approve before building anything** (a check written before approval is
   forbidden: auto-written checks become slop);
5. after the owner decides, build it (red then green) and mark the row `built` or `rejected`.

### Corrections log helper

`plugin/scripts/corrections/log.mjs`; the model never hand-edits the JSONL. The file is
`<main checkout>/.maple/corrections.jsonl` (parent of the git common dir, so every worktree shares one file).

```
node plugin/scripts/corrections/log.mjs --kind repeated|syscheck --problem "..." --suggested "type; tier; location; assertion; proof" [--session ID]
node plugin/scripts/corrections/log.mjs --status built --check <path> [--id c-xxxx] [--session ID]
node plugin/scripts/corrections/log.mjs --status rejected [--id c-xxxx]
```

Row: `{id, ts, sessionId, kind, problem, suggestedCheck, status:"suggested"}`. Update mode targets `--id`, else the newest
`suggested` row of the session, else the newest `suggested` row; it sets `status`, `check` and `updatedAt`. Exit 0 ok,
1 no matching row, 2 usage or outside git. Session id comes from `--session` (the commands pass `${CLAUDE_SESSION_ID}`)
or the `CLAUDE_SESSION_ID` env var.

## C. Postpone guard

### Enable

```json
"proactivity": {
  "mode": "warn",
  "reminders": ".maple/reminders.jsonl",
  "events": ".maple/proactivity-events.jsonl",
  "board": { "url": "https://<board>", "tokenCredential": "<name>" }
}
```

`mode` (`warn` or `block`) is required by the schema and `validate-config.mjs`; the rest is optional. **No `proactivity`
key = both hooks exit silently.** The config is read from the git toplevel of the hook's cwd, but `reminders` and
`events` (relative paths) resolve against the **main checkout**, the parent of the git common dir, so every worktree
shares them. Absolute paths are honored.

### Stop hook (`plugin/hooks/proactivity.mjs`)

On each Stop it reads the last assistant text (`transcript_path`, falling back to `last_assistant_message`, same reader
as claimed-green) and looks for deferral language:

- English: later, next session, follow-up, for now, let's wait, hold off, postpone(d), defer(red), "after X we'll".
- Hebrew: בהמשך, נחכה, אחר כך, בפעם הבאה, נדחה, לא עכשיו.

A deferral is **fine** when the same message carries a hard-gate tag `[gate: owner|prod-deploy|recordings|live-calls|customer-data|cost|secrets|ui-ux|feature]`
or a valid reminder marker `[remind: <when> | <what>]`. `<when>` is ISO with an offset or `Z`, or wall time in
Asia/Jerusalem: `YYYY-MM-DD HH:MM` (a bare `YYYY-MM-DD` means 09:00). An unparsable marker does not exempt.

Otherwise: **warn** prints `systemMessage` "proactivity (beta): you postponed '<snippet>'. Is there a way to do it now? Do it, or name the gate [gate: ...] and add [remind: <when> | <what>]."; **block** returns `decision:block` with
the same text, once per turn (when `stop_hook_active` is true it only warns, so a session is never trapped).

Every valid `[remind: ...]` appends `{id, ts, sessionId, cwd, due (UTC ISO), what, status:"open"}` to the reminders
file; an open reminder with the identical `what` + `due` is not added twice. Every check appends
`{ts, sessionId, verdict, snippet (<=120), mode, firedBlock}` to the events file, `verdict` = `ok` (no deferral, or
exempted by a gate tag), `deferral-unmarked`, or `reminder-created`.

### Reminder delivery (`plugin/hooks/reminder-delivery.mjs`)

Registered on **SessionStart** and **UserPromptSubmit**. When `proactivity` is configured and an open reminder is due
(`due <= now`), it injects `additionalContext`: "Due reminder(s): <what> (from session <id>, due <when>, id <rid>). Act on it now or
re-schedule with a new [remind: ...]." Each delivery stamps `deliveredAt`; an unacknowledged reminder is delivered again
at most every 2 hours. This is the scheduled enforcement: a reminder cannot be forgotten, only closed or snoozed.

### Reminders CLI

`node plugin/scripts/reminders/cli.mjs list [--all] | done <id> | snooze <id> "<when>"` (an unambiguous id prefix works).
`snooze` moves `due`, reopens the reminder and clears `deliveredAt`. Exit 0 ok, 1 not found, 2 usage.

### Board hook-out (optional, flagged by the `board` key)

With `proactivity.board.url` set, every newly created reminder is also POSTed to `<url>/v1/missions`
(`{title, due, source, reminderId, sessionId, cwd}`). The token comes **only** from the env var `MAPLELENS_WRITE_TOKEN`
(inject it with `maple-secret`; `tokenCredential` just names the stored credential). The hook never reads a credential
file; no env var, a non-https URL (http only for localhost) or any error means skipped silently. Tested for the request
shape only; no live board was contacted.

## Fail open

Unparseable input, a missing or malformed transcript or config, no git repo, a locked or unwritable file, any exception:
message to stderr, exit 0, no block. The hooks read only the transcript, `maple.config.json` and the `.maple/` files.

## Known limits (beta)

- Keyword heuristic. Text inside code blocks, backticks and "double quotes" is ignored; a phrase right after not / no /
  never / n't / without / nothing to / לא / אין (at most one word between) is ignored. Anything subtler is not understood.
- "after X we'll ..." flags plain sequencing ("after the build we'll deploy"); `follow-up` flags a noun that is not a
  postponement. Expect false positives; the event snippets are for reviewing them.
- One gate tag or reminder marker anywhere in the message exempts every deferral in it (no per-deferral matching).
- The snippet is the first deferral only. A reminder is not tied to a work item, only to its `what` text.
- Reminders are delivered only when a session starts or the owner submits a prompt; nothing wakes an idle machine.
- File updates use a best-effort lock; two sessions writing within the same millisecond could lose one update.

## Review about 2026-12-14

Read the events file: count `deferral-unmarked` vs `reminder-created` vs `ok`, false positives from the snippets, and how
many reminders were done vs snoozed repeatedly. Read `corrections.jsonl`: `built` vs `rejected` vs stuck `suggested`.
Keep, tune the phrase lists, or remove.
