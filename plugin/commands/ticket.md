---
description: "Hold a board-task ticket for this session: bind (/ticket T913), create (/ticket new \"title\"), log progress (/ticket log \"...\"), wait (/ticket wait \"<on what>\" or /ticket wait --owner \"<question>\"), show, or close (/ticket done). Session tickets, docs/session-tickets.md."
argument-hint: "[T###] | new \"<title>\" | log \"<what was done>\" | wait [--owner] \"<on what>\" | done"
allowed-tools: ["Bash"]
---

# /ticket - this session's board-task ticket

Every session works under a ticket for one board task (docs/session-tickets.md). Arguments: **$ARGUMENTS**

Run exactly one command, passing the arguments through unchanged (none = show the current ticket):

`node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/tickets/cli.mjs $ARGUMENTS --session "${CLAUDE_SESSION_ID}"`

Say what it printed in one line. If it exits non-zero, show the error and stop. Take a new ticket each time you move to
a different task, and log what you did (`/ticket log "..."`) before you finish. When you can only wait (on the owner, a build, another session), say on what with `/ticket wait "<on what>"`: the desk then sends no idle notices for it until your next `/ticket log` (`/ticket log "WAITING: <on what>"` does the same). A wait on the owner starts with `owner:`: use `/ticket wait --owner "<question>"` (that is what puts it in the owner's queue; the board task still needs its why/ask). The desk ends a wait on a later log or a commit naming the task; `/ticket` show brings the local flag in line with it.
