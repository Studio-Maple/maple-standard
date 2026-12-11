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

- [ ] **#T65 — Guard hook timeout denies the command.** A guard hook that runs past its time limit is treated as allow today (fail-open): a command built to stall a guard gets through, as two reviews showed (keyring flag run, 500 KB heredoc run). The dispatcher sets its own deadline below the harness limit and answers deny with a plain reason when a guard has not decided in time; each guard also refuses input above a size it cannot inspect. Tests: a stalled guard gives deny with exit 2; a normal command is unaffected; timing does not depend on machine load.
  planned: 2026-12-13
  by: plugin CEO

- [ ] **#T64 — Machine gate lock: first come, first served.** The machine gate lock has no queue: when the slot frees, whichever waiter polls first takes it, so a repo that launches gates back to back starves the others (a land waited 25 minutes behind three runs of another repo). Each waiter takes a numbered ticket in the lock dir; a freed slot goes to the lowest live ticket; a ticket whose pid is dead is dropped. Built with #T51. Tests: two waiters keep their order, a dead waiter is skipped.
  planned: 2026-12-13
  by: plugin CEO

- [ ] **#T63 — Gate rules: warn a week, then block; red-green first.** Owner decision on the board (the board app's D109, 2026-12-11): a new gate rule goes into every app's fast checks, warns for seven days from a dated start, then blocks, with no flag to extend. First rule: a fix's test must fail before the fix (run the new or changed test against the parent commit's code; it must fail there and pass now). Tests for the date switch and for a test that passes on both sides.
  planned: 2026-12-17
  by: plugin CEO

- [ ] **#T62 — Capture owner asks in PM sessions.** Owner decision on the board (the board app's D108, 2026-12-11): in PM sessions only, warn mode. A UserPromptSubmit hook appends each owner ask to a local log; the PM links it to a task, answers it or dismisses it within 24 hours; asks still open after that are listed back to the PM at session start and on stop. Needs a marker for which session is a PM. No ask text leaves the machine. Tests incl. the 24-hour list.
  planned: 2026-12-17
  by: plugin CEO

- [ ] **#T61 — Credential store: agents cannot write or delete entries.** The credential store guard denies reads and cmdkey writes, but not CredWrite/CredDelete, New-/Remove-StoredCredential, keyring set/delete, security add-/delete-generic-password, secret-tool store/clear, or interpreter code doing the same. Deny every agent write or delete of any entry (the owner path is store-secret.ps1). Reads of names, exists and text mentions stay allowed. A consuming project relies on this for an owner-only ON switch. Fixtures: each write form denied, each mention allowed.
  planned: 2026-12-12
  by: plugin CEO

- [ ] **#T60 — Shared ledger repo: locked writes, no stash.** Uncommitted edits of two sessions in a shared ledger checkout were swept into a stash by a pull with autostash. (1) task.mjs and the ledger tools take the desk's intent lock, commit only their own file and pull with plain rebase. (2) A guard refuses git stash, --autostash, reset --hard, checkout of files and clean in a repo that holds a ledger. (3) A hand edit left uncommitted is refused at the next ledger write by another tool, naming the file. Need the lock's path and format from the desk. Tests for each refusal.
  planned: 2026-12-15
  by: plugin CEO

- [ ] **#T59 — Ledger: a cancelled task is a closed entry.** Pilot: 437 of 472 open-looking entries in one ledger were cancelled; cancelling leaves the checkbox open. The writer marks a cancelled task closed (checked box, status cancelled) and sweeps it like a done one; the pre-commit refuses an open box with status cancelled on new and changed entries; a one-time migration command converts existing ones and passes the bulk-loss rule because nothing open vanishes. Tests incl. the migration on a fixture ledger.
  planned: 2026-12-14
  by: plugin CEO

- [ ] **#T58 — Owner wait needs options or steps.** Owner: no waiting on him without an action item or a guide. /ticket wait --owner, task.mjs waits=owner and the ledger pre-commit refuse an owner wait that carries neither an ask with 2 to 4 options nor steps. No skip flag. The pre-commit checks new and changed entries only. Built together with #T55. Negative tests: bare prose question, one option, five options, empty steps.
  planned: 2026-12-14
  by: plugin CEO

- [ ] **#T57 — Ledger: title lint, duplicate refusal, parent tasks.** Owner: the board is unreadable. Enforced in task.mjs add/set and the ledger pre-commit, for new and changed entries only. (1) Title is a short label, 8 to 60 chars, no ids, SHAs, paths or code names; refusal suggests a short form. (2) add refuses a near match of an open task and names it; exits are --parent or --not-dup with a reason. (3) parent field; a parent closes only when its children are closed. (4) A read-only report per ledger of long titles and duplicate clusters. Negative tests for each.
  planned: 2026-12-15
  by: plugin CEO

- [ ] **#T56 — Drive proofs: custom driver per app, and a UI task closes only with proof.** Owner: each app uses efficient global or custom drivers for proofs. (1) maple.config.json drive.driver names a per-app driver script for flows the shared drive CLI cannot reach; it writes the same proof.json contract and runs under a time cap. (2) task.mjs done refuses a task tagged ui without a passing proof.json for that task at or after the landed SHA; no flag skips it. (3) One browser per run, fixtures over live login. Negative tests: no proof, failed proof, proof older than the SHA.
  planned: 2026-12-16
  by: plugin CEO

- [ ] **#T55 — Owner command walkthroughs as structured steps.** Owner request: commands he must run reach him as a walkthrough the board renders, not prose. task.mjs --step and /ticket wait --owner accept structured steps (label, command, in, expect, warn) in the shape the board reads. Enforced by code: an owner wait whose text holds a command line outside a step is refused, and so is a step holding a secret-looking value (name the credential target). Tests for both refusals.
  planned: 2026-12-15
  by: plugin CEO

- [ ] **#T54 — Guards: a pure read naming a deploy or approval script passes.** The deploy and migration guards refuse read-only commands whose text names a deploy script or the approval script (cat, grep, sed -n, head, git log/diff/show on it). Match only a segment that executes the script; a reader segment with no output redirect passes. Running, editing, copying or piping the script into an interpreter stays refused. Allow fixtures for each read form and deny fixtures for each run form.
  planned: 2026-12-14
  by: plugin CEO

- [ ] **#T53 — tickets: an owner answer in chat clears the owner wait.** A session sets an owner wait on its ticket, the owner answers in that session's chat, and the board keeps the question in his queue. On the next owner prompt in a session whose ticket has an owner wait (UserPromptSubmit), the hook denies the session's next write until it runs /ticket answer (records the answer, clears the wait) or /ticket wait --owner again to say the question is still open. Negative tests for both exits.
  planned: 2026-12-15
  by: plugin CEO

- [ ] **#T52 — task close: evidence SHA from another repo.** task.mjs done --landed checks the SHA only in the app's own repo, so a task whose work landed in another repo closes with --no-evidence. Add --repo <path>: the SHA is verified as reachable from that repo's target branch and recorded with the repo name. Negative tests: SHA absent from that repo, unmerged SHA, path that is not a git repo.
  planned: 2026-12-15
  by: plugin CEO

- [ ] **#T51 — Gate: watchdog on a silent step.** A consuming project's land hung 44 minutes in one shell test while holding the machine lock. A gate step with no output for a configurable time (default 10 minutes) is killed with its process tree, the run fails naming the step and its last lines, and the lock is released. A lock holder also has a maximum hold time (default 60 minutes): past it the holder is killed and the slot freed. Tests for each.
  planned: 2026-12-14
  by: plugin CEO

- [ ] **#T50 — Gate: plugin-only config keys do not widen the affected set.** One added line under maplework in maple.config.json made a consuming project's ci:gate treat everything as affected (26+ minutes under the machine lock). The affected-set logic compares config by key: a change confined to keys no check reads (maplework.*, tickets) widens nothing; any other key keeps today's full run. Unknown keys fail closed. Tests for both.
  planned: 2026-12-14
  by: plugin CEO

- [x] **#T49 — Ledger: a commit cannot drop open tasks in bulk.** One commit removed 317 tasks (137 open) from a consuming project's tasks.md and nothing caught it for 19 hours. check-ledger --staged, the ledger guard and the intent-repo pre-commit hook refuse a change where open tasks present before are gone afterwards without being closed or cancelled (more than 3 in one change), naming the ids. Tests: bulk loss refused, a normal close and sweep pass.
  planned: 2026-12-11
  by: plugin CEO
  landed: b38def229d
  status: done

- [x] **#T48 — Guard: agents cannot read session inbox keys or write session pipes.** A desk will deliver owner messages into running sessions through each session's local inbox. Deny agents any read of the per-session key files and the session map under the Claude config dir, and any direct write to a session message pipe, in every shell and file tool; the desk process is the only writer. Fixtures for read, copy, glob and script forms.
  planned: 2026-12-12
  by: plugin CEO
  landed: 8c9c800714
  status: done

- [ ] **#T47 — Tickets: 5-minute one-line progress log, enforced by a block.** Heartbeat default 5 minutes (D108). In block mode a bound session whose last log is older than that is denied its next write or commit until it logs; the log is one line with a length cap, 'nothing new' allowed; waiting sessions are exempt. Block becomes the default mode wherever a desk serves the project. A fast-tier check fails when a project turns tickets off or to warn. Tests for each.
  planned: 2026-12-12
  by: plugin CEO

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

- [ ] **#T34 — Owner approvals over Telegram (prod migration and exception approvals).** Relayed by a PM: an Approve/Reject button in Telegram. A tap writes the same single-use record the CLI writes; agents request, never approve.
  planned: 2026-12-12
  by: plugin CEO
  why: The owner confirmed directly on 2026-12-10 (D105): build it now, migrations first, harden after.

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
