---
description: "BETA, owner-only: a problem keeps coming back despite being discussed. Diagnose why the rule did not stick and SUGGEST one deterministic check (never builds it unasked)."
disable-model-invocation: true
allowed-tools: ["Bash", "Read", "Glob", "Grep"]
---

# /repeated - this problem keeps coming back

The owner typed this because a problem recurs even though it was discussed (BETA, D089, docs/proactivity.md). Only the owner
can start it (`disable-model-invocation`); never invoke it yourself. Extra words after the command: $ARGUMENTS

Do exactly this, in order:

1. **Identify the recurring problem.** Look at the current conversation, `.maple/corrections.jsonl` in the main checkout
   (`node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/corrections/log.mjs` writes it; read it with Read), and the docs ledgers
   `decisions.md`, `gaps.md`, `tasks.md` (paths per `maple.config.json` `docs.*`, default `docs/`). If $ARGUMENTS names it, start there.
2. **Say in 1-2 lines why the existing rule or instruction did not stick** (e.g. it is prose only, nothing fails when broken,
   it lives in a file the session never reads, it conflicts with another rule).
3. **SUGGEST - do NOT write - ONE deterministic check** that would catch it automatically. State all of:
   - type: unit test, flow, lint rule, hook, or gate step
   - CI tier: fast, gate, heavy, or flows
   - file location (where it would live)
   - the exact assertion (what it checks, in one sentence)
   - how to prove it: red on the bad case, green on the fixed case
4. **Log the suggestion** with the helper (never hand-edit the JSONL):
   `node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/corrections/log.mjs --kind repeated --session "${CLAUDE_SESSION_ID}" --problem "<problem>" --suggested "<type; tier; location; assertion; proof>"`
   If the owner has the exact bad example and a one-line fix at hand, log it as `--kind candidate --example "..." --fix "..."` instead; `docs/correction-to-lint.md` turns candidates into rules with `scripts/rules/new-rule.mjs`.
5. **Ask the owner to approve before building anything.** Writing the check before approval is forbidden (auto-written
   checks become slop). Stop after asking.
6. Only after the owner answers: if approved, build it, prove red-then-green, then run
   `node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/corrections/log.mjs --status built --check <path-to-the-check>`; if declined, run it with
   `--status rejected`. Do not expand scope beyond the one check.
