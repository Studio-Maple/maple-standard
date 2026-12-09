---
description: "BETA, owner-only: turn what the owner just said into a systematic check in future CI. Usage: /syscheck <what to check>. SUGGESTS the check and waits for approval."
argument-hint: "<what should be checked systematically>"
disable-model-invocation: true
allowed-tools: ["Bash", "Read", "Glob", "Grep"]
---

# /syscheck - make this a systematic check in future CI

The owner states the expectation directly (BETA, D089, docs/proactivity.md). Only the owner can start it
(`disable-model-invocation`); never invoke it yourself. The expectation: **$ARGUMENTS**

No argument given? Ask the owner one line: what should be checked. Then:

1. **Restate the expectation** as one testable sentence.
2. **SUGGEST - do NOT write - ONE deterministic check** that enforces it automatically. State all of:
   - type: unit test, flow, lint rule, hook, or gate step
   - CI tier: fast, gate, heavy, or flows
   - file location (where it would live)
   - the exact assertion (what it checks, in one sentence)
   - how to prove it: red on the bad case, green on the fixed case
   Look at the existing gates and tests first (`docs/quality.md`, `maple.config.json` `ci.tiers`) and prefer extending an
   existing check over adding a new one.
3. **Log the suggestion** with the helper (never hand-edit the JSONL):
   `node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/corrections/log.mjs --kind syscheck --session "${CLAUDE_SESSION_ID}" --problem "<expectation>" --suggested "<type; tier; location; assertion; proof>"`
4. **Ask the owner to approve before building anything.** Writing the check before approval is forbidden (auto-written
   checks become slop). Stop after asking.
5. Only after the owner answers: if approved, build it, prove red-then-green, then run
   `node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/corrections/log.mjs --status built --check <path-to-the-check>`; if declined, run it with
   `--status rejected`. Do not expand scope beyond the one check.
