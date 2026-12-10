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

- [ ] **#T46 — Strict tickets: block mode never fails silently.** In block mode: loud warning when no desk serves the project, the app is unknown, or the token is missing; unbound shell writes are checked like file edits; the desk registry carries the credential ref.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T45 — Gate policy 6: migration approval lasts until applied, 24h max.** Replace the fixed 4h window: valid until that migration is applied, capped at 24h, for terminal and Telegram approvals. Negative test: an applied or older-than-24h approval is refused.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T44 — Gate policy 5: security reviewer approves confirmed false positives.** A logged false-positive approval with reason and reviewer; the owner approves only real risk acceptance. Needs a mechanism an agent cannot use on its own findings. Design goes to the owner before build.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T43 — Gate policy 4: stamp follows a code and input hash.** Data-only changes (allowlist, image-debt files) do not void a green heavy run; only the affected checks re-run. Negative test: a code change voids the stamp.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T42 — Gate policy 3: live-scan findings on unchanged surfaces warn.** ZAP findings on hosts or routes the release did not change are warnings. Needs a definition of changed surface that fails closed when unknown. Negative test: a finding on a changed route blocks.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T41 — Gate policy 2: unchanged third-party image findings become dated debt.** New findings in images the release did not change are recorded as dated image debt with a report. Still block: a critical with a fix available, or an image the release changed. Negative tests for both.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T40 — Gate policy 1: secret scan covers the release's commits.** Scan HEAD ancestry since the last production stamp, not all refs. Negative test: a secret in a release commit still blocks.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T39 — Commands and skills: every plugin script call resolves the newest installed copy.** 15 command and skill files still call plugin scripts through the session-start plugin root, so a long-lived session keeps running old code after a fix lands (seen: an old /ticket client made a duplicate task). Route every node script call through hooks/run-latest.mjs, give the bash worktree scripts (wt-start, wt-land, wt-preview, wt-reap) the same newest-copy resolution, and add a lint that fails on a direct plugin-root script call in commands or skills.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T38 — Pre-deploy: catch new image CVEs at the start of the run.** A release lost 75 minutes when the Trivy database published new advisories for third-party images mid-day and the image scan ran last. At the start of a run: refresh the Trivy DB once, compare its date with the last green stamp's, and scan the third-party (pulled, not built) images first as a blocker; findings covered by dated image debt still pass. Built images stay in the long phase. Tests with a fake trivy.
  planned: 2026-12-11
  by: plugin CEO

- [ ] **#T37 — Live scan: the configured user agent never reaches ZAP.** predeploy live userAgent is used by the reachability and header probes but buildPlan/containerScript never pass it to ZAP, so a bot-protected site can show the probes and ZAP different pages. Pass it to ZAP (or document that it is probe-only) and add a test on the generated plan.
  planned: 2026-12-12
  by: plugin CEO

- [x] **#T36 — maple-land: a pre-push hook rejection is not a non-fast-forward.** When the pre-push hook declines the push, the land queue reports 'push rejected (non-ff: target moved)', retries the batch 3 times and ends with 'target keeps moving'. Classify git push failures: hook declined (stop at once, show the hook output, no retry), non-fast-forward (retry as today), other (stop). Tests with a fixture hook that exits 1.
  planned: 2026-12-11
  by: plugin CEO
  landed: fe40b76f1b
  status: done

- [x] **#T35 — Owner approvals: close the gaps an agent could walk through.** Audit 2026-12-10: (1) fast-lane --owner-approved is free text any session can pass, no terminal check; (2) allowlist, decisions and image-debt files ask on Write/Edit but shell writes are not guarded; (3) the emergency override script is protected only by its terminal check, not by the hook; (4) the prod-migration approval is reusable until expiry, not single-use; (5) no approval record is signed. Fix 1-4 with hook rules and tests; 5 goes with #T34.
  planned: 2026-12-12
  by: plugin CEO
  evidence: none
  why: items 2-3 landed as 372e905 (v0.40.1); items 1, 4, 5 moved to the Telegram approvals work (#T34) by owner decision D105
  status: done

- [ ] **#T34 — Owner approvals over Telegram (prod migration and exception approvals).** Relayed by a PM: an Approve/Reject button in Telegram. A tap writes the same single-use record the CLI writes; agents request, never approve.
  planned: 2026-12-12
  by: plugin CEO
  why: The owner confirmed directly on 2026-12-10 (D105): build it now, migrations first, harden after.

- [x] **#T33 — Pre-deploy blockers --live: cheap security-header check before ZAP.** The blockers-first phase (v0.39.0) does not catch a missing security header on the live site (e.g. HSTS): that finding comes from ZAP's passive rules inside the one long ZAP run. Add a seconds-long header check to the live blockers (same rule ids and exception handling as the ZAP finding, so an allowlisted exception still applies) so the run stops before ZAP starts. Tests with a fake server.
  planned: 2026-12-12
  by: plugin CEO
  landed: dfe8494dbc
  status: done

- [x] **#T32 — Pre-deploy runner: cheap blockers first, fail fast.** Two production deploys of a consuming project were lost at the end of a long run to findings a 2-minute scan shows (live header scan; gitleaks full-history). Reorder plugin/scripts/predeploy/run.mjs so the cheap blocking scanners (secret history over all refs, live scan when --live) run first and a finding stops the run before the long scanners start. Add a preflight-only mode a project can run before its heavy tier. Tests for order and early stop.
  planned: 2026-12-11
  by: plugin CEO
  landed: 35ab297a10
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
