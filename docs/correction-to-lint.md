---
type: guide
title: Correction-to-lint loop
description: how a correction seen twice becomes a lint/gate rule whose message states the fix, how old bad examples get swept, and which prose rules in the plugin are already checks.
tags: [quality, lint, gates, corrections]
timestamp: 2026-12-09
audience: anyone turning a repeated agent mistake or review comment into a deterministic check
authoritative_for: [the candidate ledger, the rule templates and generator, the violation sweep, the prose-rule audit]
code: [plugin/scripts/corrections/log.mjs, plugin/scripts/rules/new-rule.mjs, plugin/scripts/rules/sweep-violations.mjs, plugin/scripts/rules/rules.test.mjs, plugin/templates/rules/gate-rule.mjs.tpl, plugin/templates/rules/eslint-rule.mjs.tpl, plugin/commands/repeated.md, plugin/commands/session-end.md, plugin/commands/review-aspect.md, plugin/commands/sweep-quality.md, scripts/rules/registry.json, scripts/ci-local.sh]
---
# Correction-to-lint loop

[[decisions]] D099: guidance belongs where the agent hits it, in the diagnostic at the moment code breaks a rule, not in
prose that goes stale. A correction made twice becomes a check; the check's message is the fix; old bad examples are
cleaned so agents stop copying them. Prose rules are the last resort ([[quality]]).

## 1. Capture

A correction seen a second time (by an agent, or by a reviewer) is logged as a **candidate** in
`.maple/corrections.jsonl` (the existing [[proactivity]] ledger, shared by all worktrees):

```
node plugin/scripts/corrections/log.mjs --kind candidate --problem "<what keeps going wrong>" --example "<the bad code>" --fix "<one-line fix>"
node plugin/scripts/corrections/log.mjs --list true --status suggested --kind candidate
```

`--kind review` is the same row, written by `/review-aspect`; `/session-end` (reflection step) writes `candidate`;
`/repeated` can too. A candidate needs the example and a one-line fix, because those become the rule's test and its message.
Nothing builds a rule on its own: the owner session picks candidates and runs the generator.

## 2. Build the rule

```
node plugin/scripts/rules/new-rule.mjs --type gate   --name no-raw-fetch --candidate <id> --pattern "\bfetch\(" --good "api.get(x)" --dirs src
node plugin/scripts/rules/new-rule.mjs --type eslint --name no-raw-fetch --candidate <id> --selector 'CallExpression[callee.name="fetch"]' --good "api.get(x)"
```

| | gate (plain script) | eslint (AST) |
|---|---|---|
| use when | a text pattern is enough, any file type | the shape needs the AST |
| writes | `scripts/rules/<name>.mjs` + `.test.mjs` | `eslint-rules/<name>.mjs` + `.test.mjs` |
| message | one line `file:line: name: <fix>` | the fix is the ESLint message |
| exemption | `maple-allow(<name>): <reason>` on the line or the one above; no reason, no exemption | normal `eslint-disable-next-line` with a reason |

The generator refuses a multi-line or over-200-char fix, a pattern that misses the bad example or also matches the good
one, and an existing name. It runs the generated red/green test once; a failing scaffold is rolled back. On success it
registers the rule in `scripts/rules/registry.json` and marks the candidate `built`. Gate rules run in the `fast` tier
automatically once the registry exists (`scripts/ci-local.sh`, step 1b: each rule's test, then the repo scan). An eslint rule
still needs its two wiring lines in `eslint.config.mjs` (the generator prints them).
Templates: `plugin/templates/rules/`.

## 3. Clean up old examples

`node plugin/scripts/rules/sweep-violations.mjs [--rule <name>] [--type gate|eslint] [--fail true]` lists every existing
violation as `file:line: fix`, per rule. `/sweep-quality` runs it first: a listed violation is that cycle's candidate (one
rule, one file), ahead of the commit walk. A rule is not done until the sweep is clean, because an uncleaned old example is
what the next agent copies. The eslint path needs the rule wired in; it reads `eslint -f json`.

## 4. Audit of the plugin's own prose rules

The CLAUDE.md template and the commands, checked 2026-12-09.

| Prose rule | Check |
|---|---|
| no `any` | already ESLint (`no-explicit-any`) |
| `<Database>` on `create*Client` | already ESLint (`require-database-generic`) |
| size limits per layer | already ESLint (`max-lines`) |
| layering `app → ... → lib` | already dependency-cruiser |
| no blanket `eslint-disable` | **converted**: gate rule `no-blanket-eslint-disable` (before: only the heavy suppression audit) |
| no `service_role` on the client | **converted**: gate rule `no-service-role-in-src` (scans `src/`) |
| docs synced | already the drift gate |
| never read credential files | already hooks (`deny-credential-paths`) |
| no `--no-verify` | already `hook-bypass` guard |
| CHANGELOG after significant change | already advisory (`check-docs-touched`); blocking would need a definition of "significant", left prose |
| schema changes are migrations, never dashboard edits | not checkable from the repo (the dashboard is outside it) |
| commit short batches, one clean branch | judgement; the worktree guards cover the damage |
| tests hit real boundaries | judgement; a lint cannot tell a mock at the edge from a mock in the middle |
| "ground, don't hallucinate" | judgement |

Left as prose on purpose: the judgement rows. Anything that recurs from them goes through section 1.
