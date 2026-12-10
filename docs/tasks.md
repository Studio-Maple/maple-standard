---
type: ledger
title: Tasks
description: open tasks only (`#T###`). Done tasks are swept; the record lives in CHANGELOG/git.
tags: [tasks, governance]
timestamp: 2026-07-25
audience: agents + owner. Open work only — sweep done entries
authoritative_for: [tracked future work (#T###)]
code: [node scripts/next-task-id.mjs --add --section "Inbox" --title "..." --body "..."]
---
# Tasks

One bullet per task, ≤600 chars (gate-enforced): `- [ ] **#T### — title.** body`.
A `#T` is for real future work, not a band-aid over rot you could fix now.

## Inbox

- [ ] **#T31 — Machine-wide gate lock: one gate or land at a time across all repos.** The land queue is per repo, so gates of different apps overlap and overload the machine (traced 2026-12-09). Add a machine-wide lock taken by the gate runner and the predeploy gate: a lock dir under the user's home with holder pid, repo and start time; stale when the pid is dead; re-entrant so land -> gate does not deadlock; slots configurable (default 1); waits with a progress line. Publish the protocol so a desk's land runner can take it too.
  planned: 2026-12-11
  by: plugin CEO

- [x] **#T30 — drive.mjs may write .maple/proof and a .gitignore outside the git top level.** plugin/scripts/drive/drive.mjs line ~59 appends to join(root, '.gitignore'). If root can be a sub-folder (as happened with the jev decision log), it dirties the checkout. Check how root is resolved, pin it to the git top level like jev/log.mjs logHome, add a test. Also the reason drive proof once landed in a worktree's .maple (see #T25).
  planned: 2026-12-11
  by: plugin CEO
  status: done

- [x] **#T29 — Session ticket: a waiting state the desk understands.** The desk's idle notices told sessions to run /ticket wait, which the CLI does not have (only bind, new, log, done). Decide with the MapleWork PM whether a wait state is needed (a bound session that says what it waits on, so idle notices and pushes skip it) or whether /ticket log is enough; then build or close. The notice text is being corrected desk-side.
  planned: 2026-12-12
  by: plugin CEO
  landed: 6e01a7840f
  status: done

- [x] **#T28 — maple-reap aborts a grep on every leftover dir.** maple-reap.sh around line 272: the here-string grep (grep -qiF ... <<< "$registered") prints 'Aborted' for every leftover directory on Windows Git Bash. The reap still completes, but the check it feeds cannot be trusted. Reproduce with leftover dirs under .worktrees, fix (likely a here-string/pipe issue with a large or empty value), add a test.
  planned: 2026-12-11
  by: plugin CEO
  status: done

- [x] **#T27 — Guard hooks fail open silently on a malformed payload.** A PreToolUse payload that does not parse makes guard.mjs exit 0 with no event, so a broken payload looks the same as an allow. Keep failing open (a hook bug must not stop work) but record it: write one event (kind pretool, verdict payload-error) and a stderr line. Add a test. Found by a block-mode probe on 2026-12-10.
  planned: 2026-12-11
  by: plugin CEO
  status: done

- [x] **#T26 — maple-land cannot update a task whose ledger lives in an intent repo.** After a land, maple-land prints 'could not update task T###: not found in tasks ledger': it looks only in the repo's own docs/tasks.md. A project whose ledger is in a separate intent repo (docs.intentRepo + docs.intentFolder in maple.config.json) never gets its task updated on land. Fix: resolve the ledger the same way task.mjs does, then update there. Test with an intentRepo fixture.
  planned: 2026-12-11
  by: plugin CEO
  status: done

- [x] **#T25 — drive CLI: mobile viewport option for proof.** Smart Memorial captured #T3 proof at desktop 1280px only: the drive CLI has no viewport option. Add a --viewport flag (mobile/tablet/desktop presets and WxH) and record it in proof.json, so mobile-first apps can prove the mobile layout. Also check why that proof landed under the worktree .maple/ and not the main checkout (v0.35.0 moved it; the session may run an older plugin). by: plugin CEO.
  status: done

- [x] **#T24 — maple-land.sh gate fails in _land: pnpm rejects the node_modules junction.** In a consuming pnpm-workspace project every /wt-land fails at the gate step in .worktrees/_land. pnpm refuses the linked node_modules (workspace hoist directory is not a real directory, then ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH). First seen on that project's #T10 land. Fix the script so the _land worktree gets a real install (or no junction) on pnpm workspaces; add a test. by: plugin CEO.
  status: done

- [x] **#T23 — Ticket CLI reports a slow machine as desk down.** Under load the maple-secret + PowerShell credential read takes 10s+, the 5.5s spawn cap fires and callDesk says down. Fix: generous cap for the model-invoked CLI, a distinct slow kind reported honestly, CLI success/failure refreshes the cached desk state, and a slow SessionStart health check no longer disarms block mode for the whole session. by: plugin CEO.
  status: done

- [x] **#T22 — check-ledger: warn on owner waits without why + ask.** Owner-queue quality (D100). check-ledger warns when a task has waits: owner but no why: and no ask: block with options, recommended first (or steps for an action item). Also warn on owner waits on archived/done tasks. Warn tier first, then error once PMs have rewritten their queues. by: plugin CEO.
  status: done

- [ ] **#T21 — Tickets in block mode across apps (D099).** All work runs through the board: switch session tickets from warn to block in every app's maple.config.json once the desks route every app (v0.32.0) and the desk-down path fails open with a clear message. Roll out one app at a time, starting with MapleWork.
  planned: 2026-12-14
  by: plugin CEO

- [ ] **#T20 — Reusable per-app driver CLI for board verification (D099 priority 2).** One tested CLI per app (Playwright/CDP) that opens a named feature in the running app, snapshots it and saves proof.png; board verification and missions attach that proof instead of ad-hoc browser automation. Feature names come from a docs/feature-map.md grown as features are touched, not written up front. Plugin ships the generic driver + skill; each app adds its feature entries.
  planned: 2026-12-10
  by: plugin CEO

- [ ] **#T19 — Correction-to-lint loop (D099 priority 1).** When an agent repeats a mistake or a reviewer repeats a correction, it becomes a lint/gate rule whose message tells the agent the fix, then old examples are cleaned up so agents stop copying them. Build the capture path (/session-end + reviews flag repeat corrections), a rule template in the plugin, and a cleanup sweep. Move prose-only CLAUDE.md rules into checks where possible.
  planned: 2026-12-11
  by: plugin CEO

- [ ] **#T18 — Gate flakes in jev/attest tests: 3 first-run failures in one night.** On 2026-12-09, first ci:gate runs failed: gate/attest.test.mjs couldn't reach the OfficeCI coordinator, jev-validate-subagent.test.mjs hung for about 12 minutes, and 7 of 18 jev unit test files failed. Each passed on rerun. Find the cause (load, network, shared state). A gate that needs a rerun trains agents to rerun past real failures.
  planned: 2026-12-10

- [ ] **#T16 — Plugin imagedebt: zero-finding row past due can't be re-baselined or removed.** 2026-11-25 (seen in a consuming project): re-baseline sets baselined after due -> image-debt-invalid; deleting the row -> image-debt-unlisted. Zero-finding rows carry no risk: allow the re-baseline or auto-close the row.
  priority: P2

- [ ] **#T14 — Give pi-run.mjs a supervised multi-turn mission loop.** plugin/scripts/jev/pi-run.mjs is single-shot (one prompt, one diff). Port MapleLens tools/jev/supervise.mjs + the fuller worktree.mjs (checkpoint/revert/patch cap) so jev-model-routing's pi executor can handle work that needs back-and-forth, not just well-scoped one-shot tasks.

- [ ] **#T13 — Bundle generic docs tooling into the plugin.** check-docs-drift.mjs + generate-docs-index.mjs are referenced by config but not bundled - non-template adopters have no copies. Generalize and ship them in plugin/scripts/, OKF-aligned per D010: frontmatter-aware gate, catalog generated from description fields, both wikilinks and markdown links validated.

- [ ] **#T12 — Harden generic safety hooks in the plugin.** Ported: deny-credential-paths, scrub-secrets, bash-guard, dirty-tree-guard, ask-gate, decision-reminder, docs-sync-reminder, parallel-session-warn. Verify each fires correctly from plugin context on a scratch project.

- [ ] **#T11 — Build /adopt-standard + maple.config.json schema validator.** Bootstrap per the adoption sequence in [[standard-architecture]]; schema validation before any file is written; skeleton stub exists.

- [ ] **#T10 — Finish wt-start/wt-land/wt-preview/wt-reap port.** Skeleton ported the worktree/lock/link mechanics; close the flagged gaps: no-default gate command per project, Supabase-CLI workaround documented per-project in tier command strings.

- [ ] **#T9 — Generalize /heal to be tracker-agnostic.** Sentry + MapleLens providers selected by maple.config.json errorTracker.provider; verification ladder pattern preserved.

- [ ] **#T8 — Build the loop pack.** Implement /sweep-errors, /burn-backlog, /sweep-quality, /detect-drift, /dev-burner orchestrator per [[loop-pack]] - the plugin currently ships stubs.

- [ ] **#T7 — Extract maplelens-core from the first consuming project's cloudflare/error-tracker.** Parameterize domain/D1/R2/AE-dataset names, tokens, Telegram config, allowed origins per the extraction table in [[maplelens]].

- [ ] **#T6 — Adopt the standard on the first consuming project.** Run /adopt-standard; verify per [[rollout]] step 2.

- [ ] **#T5 — Second-project alignment pass.** Swap in plugin equivalents where they exist; confirm project-local commands stay project-local; verify per [[rollout]] step 3. Includes OKF frontmatter migration of that project's ~65 docs pages (D010).

- [ ] **#T4 — Deploy MapleLens for the first consuming project.** Execute the deployment runbook (separate session) against the already-committed cloudflare/error-tracker/; verify per [[rollout]] step 4.

- [ ] **#T3 — Deploy MapleLens for the second consuming project.** Second instance from maplelens-core (extraction must be done first); verify per [[rollout]] step 5, including resource-namespace collision check.

- [ ] **#T2 — Turn on dev-burner loops for the adopted projects.** Standing session + /dev-burner on each; verify per [[rollout]] step 6. Requires all prior rollout steps green.

- [ ] **#T1 — Complete per-project instantiation.** Work through the README "Instantiate a new project" checklist: rename, Supabase project, Vercel project, Sentry DSN, GitHub secrets. Delete this task when done.

## In progress

## Blocked
