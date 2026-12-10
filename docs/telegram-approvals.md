---
type: guide
title: Owner approvals by a Telegram button
description: how an agent asks for a production-migration approval and the owner (or a second approver) grants it with an Approve button in Telegram; trust model, owner setup commands, limits.
tags: [hooks, telegram, approvals, supabase, migrations]
timestamp: 2026-12-10
audience: the owner setting it up, and any agent that needs a production-migration approval
authoritative_for: [the Telegram approval flow, its state under maple/approvals/, its hook rules and its owner setup]
code: [plugin/scripts/approvals/lib.mjs, plugin/scripts/approvals/request.mjs, plugin/scripts/approvals/bot.mjs, plugin/scripts/approvals/pair.mjs, plugin/hooks/guards/prod-migration-guard.mjs, plugin/scripts/predeploy/migration-approval.mjs, plugin/scripts/hooks/telegram-approvals.test.mjs, plugin/scripts/hooks/fixtures/telegram-approvals.json]
---
# Owner approvals by a Telegram button

First version (#T34). A second way to issue the production-migration approval of D074: instead of the owner typing `approve-prod-migration.mjs` in a terminal, an agent files a request, the request shows up in Telegram with **Approve** and **Reject** buttons, and a tap by a paired approver writes the same approval record (`<git-common-dir>/maple/prod-migration-approval.json`, `issuedBy: "telegram:<label>"`). The guard checks that record exactly as before: project ref, versions covered, expiry. The terminal command keeps working.

One request kind exists: `prod-migration`.

## Trust model

1. An agent may **request**; it can never approve. `request.mjs` writes one request file and never talks to Telegram.
2. Only the approver process (`bot.mjs`) holds the bot token. The owner starts it in his own terminal through `maple-secret`; agents cannot read the credential store, and the hook denies agent commands that run the process or handle its token.
3. A tap counts only when it arrives from Telegram's API over HTTPS (`api.telegram.org`, fixed in code, no override), from a Telegram user id on the approver list the process loaded at start, pressed on the message the process sent to that approver and still showing the text it sent, carrying the random value the process generated for that request.
4. The approval is built from the request **as it was posted**, held in the process's memory. The request file is not read again, so changing it after the message went out changes nothing.
5. A request is used once and waits 30 minutes at most. Every post, decision and refused tap is appended to `maple/approvals/log.jsonl`.

## Owner setup

All of it in your own terminal (PowerShell), from the project folder, never inside an agent session. `<plugin>` is the plugin's folder (the one holding `scripts/` and `skills/`); `<Project>` is your project's name.

1. In Telegram, talk to `@BotFather`, send `/newbot`, and follow it. This must be a **new** bot used for nothing else (a bot can have only one reader of its updates). Copy the token it gives you.
2. Store the token (the script asks you to paste it; it is never shown):
   ```
   powershell -ExecutionPolicy Bypass -File "<plugin>\skills\credential-manager\scripts\store-secret.ps1" -Target <Project>-Approval-Bot-Token
   ```
3. In Telegram, open the chat with your new bot and press **Start**.
4. Pair yourself. The command prints a 6-digit code; send that code to the bot; the terminal shows the name and Telegram id it came from; type `yes`:
   ```
   node "<plugin>/scripts/secrets/maple-secret.mjs" run --env MAPLE_APPROVAL_BOT_TOKEN=<Project>-Approval-Bot-Token -- node "<plugin>/scripts/approvals/pair.mjs" pair --label owner
   ```
5. Optional: pair a second approver the same way with another label. That person presses **Start** on the bot and sends the code from their own account; you check the name and id shown and type `yes`:
   ```
   node "<plugin>/scripts/secrets/maple-secret.mjs" run --env MAPLE_APPROVAL_BOT_TOKEN=<Project>-Approval-Bot-Token -- node "<plugin>/scripts/approvals/pair.mjs" pair --label second-approver
   ```
6. Start the approver process and leave that terminal open:
   ```
   node "<plugin>/scripts/secrets/maple-secret.mjs" run --env MAPLE_APPROVAL_BOT_TOKEN=<Project>-Approval-Bot-Token -- node "<plugin>/scripts/approvals/bot.mjs"
   ```
   It prints the bot's name and the approvers it will accept. Ctrl+C stops it. One approver process per project: a second start (and `pair`) is refused while one is alive.

Who is paired: `node "<plugin>/scripts/approvals/pair.mjs" list`. Remove one: `node "<plugin>/scripts/approvals/pair.mjs" remove --label <label>`. Stop the approver process while pairing, and restart it after any change to the list (it loads the list once, at start).

## How an agent requests

```
node "$CLAUDE_PLUGIN_ROOT/scripts/approvals/request.mjs" request --project-ref <ref> --versions <v1,v2,...> [--ttl-minutes 30] [--note "one line, up to 200 characters"] [--requested-by "who asks, up to 80 characters"]
node "$CLAUDE_PLUGIN_ROOT/scripts/approvals/request.mjs" status <id>
```

`request` prints the request id and "waiting for a tap in Telegram". If no approver is paired or the approver process is not running (no heartbeat in the last 90 seconds), it says so and names the terminal fallback. `status` prints `pending`, `approved`, `rejected` or `expired`. After `approved`, run the migration command again; the guard reads the approval file. The guard's own deny message also prints the request command when the project has paired approvers.

`--ttl-minutes` is how long the approval lasts after the tap (default 30, at most 240, the terminal approval's limits). The versions must name everything the push would apply, as with the terminal approval.

## What the approver sees

Plain text (no formatting is interpreted, so text supplied by the agent cannot add buttons or markup), with two buttons:

```
Approval request: production migration
Project ref: <ref>
Versions (2):
  20261004120000
  20261004130000
Approve = these versions may be pushed AND repaired (migration repair) on this project until the approval expires, 30 minutes after the tap.
Requested by: <who> (as written by the requester)
Request id: 0123456789ab
This request expires: 2026-12-10T10:30:00.000Z (30 minutes after it was made)
Note from the requester (unverified): <note>
[ Approve ] [ Reject ]
```

After a decision every approver's copy loses its buttons and gains one line: `Approved by <label> at <time>, valid until <time>.`, `REJECTED by <label> ...` or `EXPIRED ...`. A second tap is answered "Already decided"; a tap on a request from an earlier run of the process is answered with what the request file records (already approved, rejected or expired) and writes nothing. A tap by anyone not on the list is answered "You are not an approver for this project" and logged. If handling a tap fails, the phone shows "Failed, tap again."

## Files

All under `<git-common-dir>/maple/approvals/` (shared by every worktree of the project, never committed):

| File | Written by | Content |
|---|---|---|
| `approvers.json` | `pair.mjs` | `[{ id, label, chatId, addedAt }]` |
| `requests/<id>.json` | `request.mjs`, then `bot.mjs` | the request and its status (`pending`, `posted`, `approved`, `rejected`, `expired`, `invalid`) |
| `log.jsonl` | `bot.mjs` | `{ at, requestId, action, byId, byLabel, projectRef, versions, expiresAt }` per event |
| `bot.json` | `bot.mjs` | `{ pid, at }` heartbeat, rewritten every round |

## Hook rules (prod-migration-guard)

Denied for every agent tool call: running `approvals/bot.mjs` or `approvals/pair.mjs` (directly, through a wrapper or shell, after a `cd`, copied, imported from inline code, redirected into an interpreter); any write, move or delete under `<git-common-dir>/maple/approvals/` (shell or Write/Edit; a path through `.git/` or one that resolves into the common dir, not a `maple/approvals/` folder elsewhere in the project); any command that sets `MAPLE_APPROVAL_BOT_TOKEN` or names an `approval-bot-token` credential target (so keep that suffix in the target name). Allowed: running `request.mjs` (the text of `--note` and `--requested-by` is not inspected), reading anything in the tree (`cat`, `ls`, `grep`, `find` without `-delete`/`-exec`, `jq`, `sort`, `awk`, all without a redirect), `node --check` on the scripts, and `maple-secret.mjs exists <target>` for the token (true/false only).

## Known limits

- The approver process must be running in a terminal on the owner's machine. No terminal, no Telegram approval (`--service` is reserved, not built). If it restarts, requests it had posted are marked expired; ask again.
- The approval is reusable until it expires, exactly like the terminal approval. It is not consumed by one push, and a newer approval replaces it.
- The hook rules match command text. They stop the obvious routes, not a script written to hide what it does, and not a pipe into an interpreter (`cat bot.mjs | node`; the process still refuses without a terminal). The approval record itself is not signed (#T35).
- If another program reads the same bot's updates (Telegram answers 409), the process prints a loud warning, expires its open requests and keeps trying; taps made meanwhile may be lost.
- One request kind (`prod-migration`). At most 5 requests wait for a tap at once; further ones stay pending.
- Windows is the tested platform (the token comes from Windows Credential Manager through `maple-secret`).
- Under `maple-secret` the last characters of a program's output are held back until more arrives, so the two owner scripts pad each line they print; a line may show trailing blanks in a narrow terminal.
