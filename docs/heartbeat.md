---
type: guide
title: Session heartbeat beta (/role + heartbeat hook)
description: opt-in beta that lets a long-running PM or lead session report that it is alive to a MapleLens heartbeat monitor from a hook, so the owner is paged when the beats stop, even while the MapleWork desk is asleep.
tags: [hooks, commands, beta, heartbeat]
timestamp: 2026-12-07
audience: the owner and anyone enabling it in a project, or reading its events to judge whether it earns a place
authoritative_for: [the /role command, the session-roles file, the heartbeat config block, the heartbeat hook and its events, the heartbeat sender]
code: [plugin/commands/role.md, plugin/hooks/heartbeat.mjs, plugin/hooks/hooks.json, plugin/scripts/heartbeat/role.mjs, plugin/scripts/heartbeat/send.mjs, plugin/scripts/heartbeat/lib.mjs, plugin/scripts/hooks/heartbeat.test.mjs]
---
# Session heartbeat beta

> **Status:** beta, opt-in. Owner-approved 2026-12-07 ([[decisions]] D090). Same pattern as [[proactivity]] and
> [[claimed-green]]: inert without a config key, fail-open, events as JSONL under `.maple/`.

## Why

The owner wants to know when a PM session (a long-running Claude session with a standing PM or lead role) goes dead.
Such a session sends a **heartbeat from a hook**. The receiver is a **heartbeat monitor on the deployed MapleLens
(cloud)** with active days Sun-Thu, built separately in MapleLens; it pages when the beats stop. Because the receiver
is in the cloud, this works even while the MapleWork desk is asleep. An idle PM session keeps firing hooks because it
holds a **recurring timer wake**, so the beat continues without anyone typing. If that timer wake stops, the beats
stop, and that is exactly the failure the monitor pages on.

## Enable

```json
"heartbeat": {
  "url": "https://<monitor>/...",
  "credential": "<Credential Manager target name>",
  "roles": ["pm", "lead"],
  "minIntervalSec": 240,
  "events": ".maple/heartbeat-events.jsonl"
}
```

`url` (https only, http for localhost) and `credential` are required by the schema and `validate-config.mjs`; `roles`
(non-empty string array, default `["pm","lead"]`), `minIntervalSec` (default 240) and `events` are optional. **No
`heartbeat` key = the hook exits silently.**

## Declaring a role: /role

A session counts as a PM only if it declared a role. The owner-only command (`disable-model-invocation`)
`/role <pm|lead|nested|steward> [label]` tells the session to run
`node plugin/scripts/heartbeat/role.mjs set <role> [--name <label>] --session "${CLAUDE_SESSION_ID}"`. It upserts
`{sessionId, role, label, cwd, ts}` into `<main checkout>/.maple/session-roles.json` (parent of the git common dir, so
every worktree shares it). Running it again overwrites. Exit 2 on a bad role, no session id, or outside git.

## The hook (`plugin/hooks/heartbeat.mjs`)

Registered on SessionStart, UserPromptSubmit, Stop and SessionEnd. It does nothing unless `heartbeat` is configured AND the
hook's `session_id` has a role listed in `heartbeat.roles`. Then:

1. **Throttle:** a per-session state file (`.maple/heartbeat/<session>.json`) holds the last attempt; at most one send
   per `minIntervalSec`. The stamp is written on the attempt, so failures are throttled too.
2. **Send:** POST `{monitor, sessionId, project, role, label, ts, event}` to `url` with `Authorization: Bearer <token>`.
   `monitor` = `<project slug>-<role>-<label or first 8 chars of the session id>`.
3. **Token:** the hook never touches the credential store (the credential-store guard forbids it). It spawns
   `node plugin/scripts/secrets/maple-secret.mjs run --env HEARTBEAT_TOKEN=<credential> -- node plugin/scripts/heartbeat/send.mjs`
   with `{url, payload}` on stdin; `send.mjs` reads the token only from that env var. Hard 3 s timeout, awaited.
   A missing credential makes maple-secret exit 2: verdict `no-credential`, fail open.
4. **Quiet:** no output to the session, except **once per session** the `systemMessage`
   "heartbeat (beta): can't reach the monitor" on the 3rd consecutive `failed` send (a success resets the count;
   `no-credential` does not count, it is only logged).

Events (one line per attempt): `{ts, sessionId, role, monitor, verdict, httpStatus}`, `verdict` = `sent`, `throttled`,
`failed`, `no-credential`. A session with no listed role leaves no trace at all: no event, no state file, no network.

## Bye beat (SessionEnd)

When a session is deliberately closed, Claude Code fires `SessionEnd`. The hook then sends **one final beat with
`event: "bye"`**: same payload shape, same maple-secret auth path, same 3 s budget, same gating (configured, role
listed), but it **bypasses the throttle** and never shows the failure warning. Receiver contract: **`event: "bye"`
means pause the monitor until the next non-bye beat** (no page while paused; any later beat with another `event`,
e.g. a resumed session's `SessionStart`, resumes monitoring as normal). A session that dies without `SessionEnd`
(crash, kill, dead timer wake) sends no bye, so the monitor still pages on it. Sessions without a listed role send
nothing.

## Fail open

Any error (bad stdin, no git, unwritable files, sender crash, 401/500, timeout) goes to stderr or the events file, exit
0, no block. Total budget 3 s. The hook reads only `maple.config.json`, the transcript-free input and the `.maple/` files.

## Known limits (beta)

- The role is per session id; a resumed session with a new id must run `/role` again.
- A beat proves hooks fire, not that the work is sensible. An idle session stays alive only while its timer wake runs.
- The monitor side (active days Sun-Thu, paging) lives in MapleLens and is not part of this plugin.
- Tested end to end against a local stub server with a fake token; no real monitor or real token was contacted.
