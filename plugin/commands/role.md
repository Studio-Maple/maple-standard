---
description: "BETA, owner-only: declare this session's role (pm, lead, nested, steward) so the heartbeat hook reports it to the monitor. Usage: /role <pm|lead|nested|steward> [label]."
argument-hint: "<pm|lead|nested|steward> [label]"
disable-model-invocation: true
allowed-tools: ["Bash"]
---

# /role - declare this session's role

The owner typed this (BETA, D090, docs/heartbeat.md). Only the owner can start it (`disable-model-invocation`); never
invoke it yourself. Arguments: **$ARGUMENTS** (first word = role: pm, lead, nested or steward; the rest, if any, = a short label).

Run exactly one command (no label: omit `--name`):

`node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/heartbeat/role.mjs set <role> --name "<label>" --session "${CLAUDE_SESSION_ID}"`

Then say what it printed in one line. A session that never declared a role sends no heartbeat. Running it again
overwrites the role and label. If it exits non-zero, show the error and stop.
