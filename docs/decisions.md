---
type: ledger
title: Decisions
description: decision ledger (`D###` entries, newest first). Check before re-litigating anything.
tags: [decisions, governance]
timestamp: 2026-07-25
audience: agents + owner. Read before asking; cite before asserting
authoritative_for: [every settled call. Newest first]
code: [node scripts/next-task-id.mjs --add --decision --title "..." --body "..."]
---
# Decisions

Each entry: `## D### | YYYY-MM-DD | title` + 1-2 sentences (≤600 chars,
gate-enforced). The call and its pointers only — detail lives in the
affected doc/code/CHANGELOG.

## D110 | 2026-12-10 | The CI project gets a standing PM session
Owner, 2026-12-11: yes, not urgent. The shared CI project gets its own standing PM session like the other projects; until it starts, the plugin CEO plans its work.

## D109 | 2026-12-10 | Critical CVEs on an unchanged image, and pre-deploy scans after a docs-only commit
Owner, 2026-12-11. (1) A critical CVE with a fix available blocks the release even on a third-party image identical to production: the one named exception to D107. (2) A critical with no fix status on an unchanged image is dated debt with a loud line, not a block. (3) Amends D077: when a commit changes only docs or data and the code hash equals the one already scanned, the pre-deploy scan results are reused; code that was tested is not tested again.

## D108 | 2026-12-10 | Tickets block everywhere; one-line progress log every 5 minutes
Owner, 2026-12-10. Session tickets run in block mode in every project (D099, D100), and the desks must serve every project so it is real. A session holding a ticket logs one short sentence on its task every 5 minutes; 'nothing new' is a valid log. Enforcement is code that blocks (guard deny, desk checks, gate and lint checks), never a text nudge; a hook that only prints is not enforcement.

## D107 | 2026-12-10 | A release is never blocked for debt production already has
Owner (2026-12-10): do not stop, complicate or delay a deployment over a finding the version now in production has too, or has more of. The gate compares the release against the production baseline and blocks only on what the release adds or makes worse; inherited findings are recorded as dated debt and reported. This is the rule behind D106 and decides its edge cases.

## D106 | 2026-12-10 | Gate blocks only on what the release changes
Owner approved (2026-12-10) a six-part gate policy: secret scan covers the release's commits; new findings in unchanged third-party images become dated debt unless a critical has a fix; live-scan findings on unchanged surfaces warn; the stamp follows a code hash; a security reviewer may approve confirmed false positives while the owner approves real risk; a migration approval lasts until applied, 24h max. Each rule ships with a test proving a finding on a changed surface still blocks.

## D105 | 2026-12-10 | Owner approvals by a Telegram button (owner, 2026-12-10)
The owner told the plugin CEO directly: production-migration approvals get an Approve button in Telegram, as fast as possible; hardening follows. A dedicated approval bot posts each request to a fixed list of approver ids the owner pairs in a terminal; a tap writes the same scoped, expiring approval record the terminal command writes, naming who approved. Agents may request, never approve, start the bot, or read its token. A second approver is allowed when the owner pairs one. Affects: #T34, #T35, D074.

## D104 | 2026-12-09 | MapleWork UI changes are the PM's call
Owner call 2026-12-10: MapleWork board UI/UX changes need no owner approval; the MapleWork PM decides and ships, the owner tweaks afterwards (the board is an artifact, cheap to change). Scope: MapleWork's own UI only. Still owner gates: other apps' UI and features, costs, secrets, production, destructive data ops, and non-UI policy (for example reversing a guard decision). Affects: D103, MapleWork #T980 and UI-only owner-queue items.

## D103 | 2026-12-09 | Board shape: projects and goals for the human, task detail for agents
Owner call 2026-12-09. Projects and goals are abstract and clear for a human: what and why, no implementation. Sub-tasks may be more specific but their title stays simple and human-readable; agent detail (scope, files, done-proof) lives in the task description. The human manages at project/goal level; agents are held to the scoped task each time. Affects: MapleWork board model, task.mjs/check-ledger, D100.

## D100 | 2026-12-09 | Work loop: sessions must work through MapleWork, MapleWork must push sessions
Owner call 2026-12-09. The software-factory loop has two enforced halves. (1) Session to board: a session cannot do work without a bound board ticket (tickets block mode, #T21), in every app. (2) Board to session: MapleWork pings a session to pull its next runnable task and pushes it forward (work nudge, MapleWork #T982), not a cache-only ok ping. Both by mechanism (hook, desk scheduler), not by instruction. Affects: docs/session-tickets.md, #T21, MapleWork #T982, D102.

## D099 | 2026-12-09 | Board-run work: lint-from-corrections, app driver, enforced tickets
Owner 2026-12-09 (from the Lauren Tan SpaceXSI talk): priority 1 is turning every repeated agent correction into a lint rule whose message says the fix, plus cleanup of old examples; priority 2 is a reusable per-app driver CLI that produces proof (snapshot, screenshot) for board verification, with a feature map grown along the way. All work runs through the board with tickets in block mode.

## D098 | 2026-12-09 | Every open ledger task names its owner session
Owner rule, 2026-12-09. Every open task (not done/cancelled) carries by: <session name>, its responsible owner session; never a person or placeholder (by: owner, by: me are refused). Enforced like D096, added violations only: check-ledger.mjs, ledger-guard, intent-repo pre-commit. task.mjs add takes --by, else defaults to the PM session (desk.json pmSession, then maplework.pmSession, else refuses). Doc: [[ledger-flow]].

## D097 | 2026-12-09 | Owner queue, auto-resume on boot, 50-min task heartbeat
Owner, 2026-12-09. (1) Owner questions and owner actions go to one board queue: the task gets waits: owner, and the session moves on. (2) After a reboot, desks and bridges start and PMs get a resume notice automatically. (3) Owner to-dos (tokens, approvals, restarts) live on the board with name and command. (4) A session holding a running ticket must log progress every 50 min, or it is nudged and the board marks it stale.

## D096 | 2026-12-08 | Ledger flow rule: every open task is scheduled and names what it waits on
Owner rule, 2026-12-09. Every open task carries planned: YYYY-MM-DD, and a waiting task names its trigger (depends: #T### or waits: owner|session|event). It is enforced at write time by task.mjs, check-ledger.mjs, the ledger-guard hook and an intent-repo pre-commit hook. #T944, doc: [[ledger-flow]].

## D095 | 2026-12-08 | Telegram bridge kit
Bridge folders carry bridge.json; SessionStart injects the role and a bridge-up ping order, a Stop hook enforces the ping once, tool search is off in the folder, and a 10-minute Task Scheduler watchdog alerts through the other bridge's bot (owner-approved 2026-12-08). See docs/telegram-bridges.md.

## D094 | 2026-12-08 | Session tickets: every session works under a board-task ticket
Production-line rule (owner, 2026-12-08): a session binds to a board task through the desk (/ticket) before it edits or commits, takes a new ticket when it changes task, and logs what it did; no task or role is exempt. Beta hooks, maplework.tickets off|warn|block, default warn, move to block after a few days of ticket-events counts; desk down or unconfigured never blocks.

## D093 | 2026-12-08 | AWS log-read cost guard
A PreToolUse guard (aws-log-cost-guard) asks the owner before billed AWS log reads (Insights/filter scans, CloudTrail log reads, lookup-events, Athena over CloudTrail), always on in every project. KMS-encrypted CloudTrail logs make each read a paid data event.

## D092 | 2026-12-07 | Chapter-end: context-size trigger, PreCompact checkpoint, /session-end chapter mode
Owner-approved 2026-12-07. A hook injects 'run /session-end now (chapter)' once per crossing of 370K context tokens (measured from the transcript's last assistant usage); a PreCompact hook always writes a deterministic checkpoint to .maple/checkpoints/<session>.md, failing open; /session-end chapter appends a log entry plus resume note and closes nothing. See [[chapter-end]].

## D091 | 2026-12-07 | Guard denies forced/recursive worktree deletes (amends D012)
worktree-guard now denies git worktree remove --force|-f on worktree paths (.worktrees/, _land, configured root, unresolvable, or holding a link), any remove of a worktree holding a link, and rm -rf/Remove-Item -Recurse/rmdir /s of a worktree slot, also via bash -c/pwsh -Command. Incident 2026-12-07 (MapleWork): forced remove of _land followed junctions and deleted main's node_modules and ~7k files. Safe path: /wt-reap.

## D090 | 2026-12-07 | Session heartbeat beta: opt-in hook that reports a PM/lead session is alive to a MapleLens heartbeat monitor
Owner-approved 2026-12-07, beta. A session with a role (/role) sends a throttled bearer beat from SessionStart/UserPromptSubmit/Stop when maple.config.json has a heartbeat block; token via maple-secret, fail-open; the cloud monitor pages when beats stop. Amended: SessionEnd sends one final event "bye" (throttle bypassed); the receiver pauses until the next non-bye beat. Detail: docs/heartbeat.md.

## D089 | 2026-12-07 | Proactivity beta: /repeated, /syscheck and a postpone-guard Stop hook with due-reminder delivery
Owner-approved 2026-12-07, beta, review about 2026-12-14. /repeated and /syscheck (user-only) suggest one deterministic check for a recurring problem and log it to .maple/corrections.jsonl; an opt-in proactivity config block adds a Stop hook flagging unmarked postponements, a shared reminders store delivered on SessionStart/UserPromptSubmit, and an optional MapleLens board hook-out. Detail: docs/proactivity.md.

## D088 | 2026-12-02 | claimed-green Stop hook: opt-in beta that checks 'gate is green' claims against the gate ledger
Owner-approved 2026-12-02, beta, review 2026-12-09. A Stop hook (plugin/hooks/claimed-green.mjs) active only when maple.config.json has a claimedGreen block; when the last assistant message claims a listed gate green but the ledger has no passing row for HEAD it warns or blocks once, and logs an event. First consumer: one consuming project. Detail: docs/claimed-green.md.

## D087 | 2026-11-27 | Fast lane is per deploy target: staging by default, production owner-only
Amends D076. predeploy.fastLane.targets maps each deploy target (a deployGuard pattern's target label; unlabeled = production) to default | owner-only | off. Debts, permits and rollbacks are per target, so a staging debt never blocks or vouches for production, which still needs the full stamp for its exact HEAD unless an owner-approved production permit exists. Allow/deny lists stay shared (migrations denied everywhere). Absent targets = today's single lane. Owner policy 2026-11-27.

## D086 | 2026-11-19 | New direct dependencies need a written necessity note
Adding a direct dependency is blocked until deps-ledger.json has its entry: why it is needed, which existing dependency or platform/stdlib API was considered, and which more reliable alternative was considered (dev deps: why only). The hook lists existing direct deps and detected overlap; no model call. Warn first, then enforce, per the warn-to-enforce decision. Owner approved 2026-11-19.

## D085 | 2026-11-19 | The maple-secret wrapper is the only credential-store path
Secrets flow from Credential Manager into a child process's env or a temp file through plugin maple-secret run, which redacts the exact value from the child's output. Every direct retrieval (Get-StoredCredential, GetNetworkCredential, CredRead, PasswordVault, ...) is denied in every shell tool, owner-driven sessions included; the owner keeps the store UI and store-secret.ps1. Owner approved 2026-11-19.

## D084 | 2026-11-19 | Weekly live re-scan runs locally, opens a task, blocks the next stamp
Vulnerability presets re-run weekly against the deployed sha from the deploy ledger with a fresh DB, on the local desk or MapleLens scheduler, not GitHub Actions. A new CVE opens a board task and blocks the next predeploy stamp; no paging, no auto-rollback. Owner approved 2026-11-19.

## D083 | 2026-11-19 | Security guardrails pilot on MapleLens first
The guardrail layer pilots in warn mode on one consuming project, then the others a week apart, each project's warn log reviewed before its flip to enforce. Owner approved 2026-11-19. See [[security-guardrails]].

## D082 | 2026-11-19 | Security controls warn first, then enforce on a date
With no security block every control warns; maple.config.json security.enforceAfter (default adoption + 7 days, at most 30) flips a project to enforce by itself. Credential-store reads, secret printing and the MCP-tool guard bypass enforce from day one: a PreToolUse warn would already let the secret into context. Owner approved 2026-11-19.

## D081 | 2026-11-19 | Security tools: gitleaks, OSV, Dependabot
Secrets: gitleaks (not trufflehog/detect-secrets). Vulnerabilities at edit and push time: OSV (free, no token, offline DB, npm + PyPI); Socket not adopted now. Dependency bot: Dependabot with cooldown, not Renovate. Owner approved 2026-11-19. See [[security-guardrails]].

## D080 | 2026-11-19 | Add-time package thresholds: any OSV vuln or weak reputation blocks
Adding a package is denied on any OSV vulnerability in the resolved version, and a NEW package is denied under 1,000 weekly downloads, under 30 days old, deprecated, or within edit distance 2 of a top-5,000 name it is not. deps.exceptions (D###-backed) override. Owner approved 2026-11-19. See [[security-guardrails]].

## D079 | 2026-11-19 | Release cooldown is 7 days everywhere
Package managers (pnpm minimumReleaseAge 10080, npm min-release-age=7, uv exclude-newer), the add-time guard and Dependabot (weekly, cooldown default-days 7) all use 7 days. Security updates skip the bot cooldown, never the add-time OSV check. Owner approved 2026-11-19. See [[security-guardrails]].

## D078 | 2026-11-17 | A push to the production branch is not a deploy for live-scan debt when the project says it deploys nothing
predeploy.deployGuard.prodPushIsDeploy=false (default true) stops the prod-branch-push guard hit from creating a deploy-ledger record, so it creates no live-scan debt; the push is still verified against the stamp and real deploy commands are always recorded. Owner-approved 2026-11-17 for a consuming project (all Pages projects direct-upload, no git integration). Amends D060/D066.

## D077 | 2026-11-17 | Heavy stamp carry-over for data-only commits
Amends D060/D066. With gate.heavyCarryOver on, gate-cli carry gives HEAD a heavy pass carried from the nearest first-parent ancestor with a real green heavy run, only if the diff is in-place edits of listed top-level .json ledger files plus scalar maple.config.json changes at listed predeploy keys; the gate block must be unchanged. Readers re-verify it from git at every check. Predeploy is never carried; carry pays no debt. Owner approved 2026-11-17.

## D076 | 2026-11-15 | Fast lane: eligible changes deploy first, heavy + predeploy are owed after
Amends D066/D060. With predeploy.fastLane on, a commit whose diff from the nearest fully stamped commit touches only allow-listed paths (deny list wins, unclassified refused) may deploy on a time-limited permit after a green gate tier, clean pushed tree and clean gitleaks diff scan. The guard records one debt (heavy + predeploy owed within deadlineHours); until paid only a fully stamped descendant or a rollback to the base deploys. No auto-rollback. Owner approved 2026-11-15.

## D075 | 2026-11-15 | Predeploy preflight stop
A predeploy run that could stamp (full, clean tree) runs the gate's own fast verdicts first and stops (exit 1, stage "preflight" report, no scanner started) if any fail. Preflight adds no new rule; runs that cannot stamp treat it as advisory. Owner approved 2026-11-15.

## D074 | 2026-11-12 | prod-migration-guard: Supabase migrations against a prod ref need an owner-issued per-version approval
After a cloud agent pushed 11 unapproved migrations to prod (2026-10-04), db push / migration up|repair / remote db reset on a prod or unknown target are denied unless the owner-only approve-prod-migration.mjs (30 min TTL) wrote <git-common-dir>/maple/prod-migration-approval.json naming the ref and every pending version. Tool calls cannot touch that file or script. Only covers sessions running this plugin.

## D073 | 2026-11-11 | Heavy and predeploy passes may come from a verified OfficeCI job (gate-cli attest)
Amends D066/D060: besides a green local run, a heavy stamp or a STANDARD predeploy stamp (never --live) may be imported with gate-cli attest --officeci-job, which re-checks the coordinator: job passed exit 0 on attempt 1, same origin repo, tier success line, officeci-sha equal to the sha. Records carry who=officeci:<job>, via=attest. Hand-written stamps and gate-cli stamp/pay stay blocked; plugin 0.16.0.

## D071 | 2026-10-07 | Heavy tier runs against an isolated throwaway Supabase stack, never a dev stack
Incident 2026-10-07: heavy used the owner's dev stack (types-freshness red from unlanded migrations in one project; data-loss risk on reset in another). maple.config.json ci.stack {projectId?, portBase} makes plugin/scripts/gate/ci-stack.mjs copy supabase/ to <git-common-dir>/maple/ci-stack, rename project_id to <id>-ci, pin every port into portBase..+9, start fresh, db reset, always tear down (pid lock, orphan sweep). Without ci.stack heavy warns. See [[quality]], [[docker]].

## D070 | 2026-10-07 | scrub-secrets scans docs/ and carries every pattern of a consuming project's scrubber
D065 dropped a consuming project's own scrubber, which was a superset of the plugin's. The plugin hook now ports all of it (sb_secret_, ASIA, labeled AWS secret/session, Cloudflare token/global key) and no longer skips docs/ reads: a secret pasted into a doc is exactly what must not reach the model, and the skip only protected pattern examples (docs use obviously-fake values). Plugin 0.13.4.

## D069 | 2026-10-07 | Worktree removal fails closed; plugin cache never deletes a version in use
maple_remove_worktree now resolves node tools (strip-links.mjs + verify-no-links.mjs, lstat-only, no PowerShell) at call time and refuses, deleting nothing, if they are missing, fail, or any link survives an independent re-scan; every caller treats that as kept. sync-plugin-cache keeps superseded versions 24h and while a live .in_use pid exists. Incident 2026-10-07: cache update deleted the running lib's dir, the strip no-oped (D012). Supersedes the .ps1 strip.

## D068 | 2026-10-07 | Gate run workspaces are disposable: pruned at run end, capped, and a free-space floor guards starts
Incident 2026-10-07: unpruned runs/ filled C: with 298 GB. Every gate/live run deletes its scan copy in a finally, keeping run.json and small reports; startup prune + predeploy.runs {keep 5, maxGB 10}; pid-locked dirs of live runs are never touched; links are unlinked, never followed (D012); minFreeGB 20 refuses starts. Agents may run run.mjs prune/doctor. See [[predeploy-gate]].

## D067 | 2026-10-07 | Supabase MCP listings are answered with refs, not run
The connector token lists only its default org, yet get_project reaches other orgs by ref. Sessions read the partial list as "only one project exists". mcp-guard answers list_projects/list_organizations with this repo refs (maple.config.json supabase.*ProjectRefs, supabase/.temp/project-ref) and says to call tools by ref.

## D066 | 2026-10-06 | Gate v2: light landings, batched heavy runs, production unchanged
Commit: staged lint only. Landing on dev: affected-only fast tier, no Docker; ready worktrees land as one batch via a queue that never steals a live lock. Heavy checks (live RLS, @smoke on a gate-only port, plugin integration suites, Jev audit - amends D059) run batched: before promotion and on a daily local schedule; dev may be red between runs. Prod keeps D060 plus a green heavy run on that sha and zero gate debt. Gate skips only for listed reasons, recorded as debt. One bash gate runner; ps1 is a shim.

## D065 | 2026-10-06 | Hooks v2: plugin-only, one guard process per event
Hooks live only in the plugin; a project copy fails the fast tier. Removed: eslint-fix, size-warning, build-counter (supersedes D003 project set; lint/size/types run at commit), the three Stop reminders, parallel-session-warn, ask-gate (supersedes the D054 hook). Remaining guards run in one process per event, Bash and PowerShell alike, adding: no --no-verify/hooksPath override, a deploy-guard baseline config cannot empty plus prod-branch pushes, prod Supabase MCP mutations denied, worktrees only under .worktrees.

## D064 | 2026-10-05 | New dependencies enter at the latest release, enforced at add-time
Hand-edited dependency versions in package.json are hook-denied (use pnpm add); pinned installs behind the latest major are denied in bash-guard. A diff-scoped ci:fast check fails any added/changed dep not on the latest major unless an exception cites a D###. pnpm minimumReleaseAge keeps latest supply-chain-safe; Dependabot still handles drift of untouched deps.

## D063 | 2026-10-02 | Third-party image debt is a dated, shrink-only gate category, never an allowlist
Third-party VM images cannot reach zero findings on our timeline. predeploy.imageDebt: a committed per-image ledger (owner, plan, due, snapshot). Reported as its own NOT ZERO block; the gate fails on any finding outside the snapshot, a changed digest, findings left after due, an unlisted third-party pin, our own image listed, or an uncommitted file. Snapshots grow only via run.mjs --rebaseline-image-debt (reviewable diff, due never extended). Stamp binds the file hash. Builds on D061/D062.

## D062 | 2026-10-01 | Gate scans third-party images by ref; decision entries may be rule-wide under a severity ceiling
trivy-image takes {name, ref} to pull and scan an image exactly as deployed (the VM runs ~15 third-party images the gate never saw: a hole, not a zero). A decision-backed entry may use scope * only with an exact rule id and maxSeverity: for advisory noise that belongs to the rule, not a resource (e.g. Supabase unused_index), where one entry per finding would bury the list. A worse finding of the same rule still blocks, and the report counts what it covers. Builds on D061.

## D061 | 2026-10-01 | Pre-deploy gate: permanent decision-backed exceptions, essentials only; suppressions flagged unless backed
Second exception list predeploy-decisions.json beside the expiring allowlist (kept empty): scanner + rule + exact file#resource scope + D### (must exist in docs.decisions) + why + reviewed date. No expiry; the gate fails on a missing D###, a stale scope, or a review older than decisionsMaxAgeDays (180). Reported as its own NOT ZERO count with the essentials-only rule. Ignore files and suppression comments stay flagged unless backed. See [[predeploy-gate]].

## D060 | 2026-10-01 | Pre-deploy gate is enforced by the plugin, zero findings, expiring allowlist
predeploy block in maple.config.json: local checks + one workflow_dispatch remote leg, stamp bound to sha+config+allowlist hashes, PreToolUse deploy guard (no bypass; owner-only TTY emergency override, default off). Live ZAP is a full active scan of live targets run post-deploy; unscanned deploys block the next stamp. Only guards: no real customer credentials, no PSTN calls. See [[predeploy-gate]].

## D059 | 2026-09-23 | Per-function Jev quality gate lives in the plugin
Every landing checks the functions it created or edited: the plugin audit (opt-in, maple.config.json quality.jevAudit) runs in maple-land.sh after CI and in MapleLens missions, which call the plugin, not a copy. Exact duplicates block deterministically; Jev rules fail open. Accepting a finding takes a visible jev-audit accept comment, never a flag. See [[quality-gate]].

## D058 | 2026-09-23 | jev-model-routing: invert to Pi-first, add a 5-rung ladder + credential cache
Default executor is now the cheapest: Pi/gpt-5.6-luna whenever Pi is available; Jev escalates (small->luna, medium->terra, big/risky->sonnet/opus) only at confidence >=0.8, never defaults to opus on fail-open. Ladder + escalation in ladder.mjs; pi-run.mjs takes --model. client.mjs adds a short-TTL DPAPI-encrypted per-user credential cache (never plaintext on disk) to cut the ~1.5s PowerShell round trip. See plugin/README.md Jev section.

## D057 | 2026-09-23 | Jev decision-model integration: routing, skill-select, search, sub-agent validation
Wired TypeSafe's Jev (typed choice/score/probability, ~0.5s, never text) into the plugin: jev-model-routing/jev-skill-select/jev-search skills + a SubagentStop validator hook, shared client/config/redact/log under plugin/scripts/jev/. Fail-open everywhere (no key/timeout/malformed -> allow/fallback); new jev.* schema key. Concept ported from kerpopule/hermes-jev-skills (MIT); client shape from MapleLens tools/jev/client.mjs. See plugin/README.md Jev section.

## D056 | 2026-09-16 | maple-standard lives at <projects-root>/Maple-Standard, not under a project's directory
The standard stopped being a sub-project of one repo once several projects consumed it; the nested path made it look like one project's dependency. It is now a top-level sibling of the projects it serves. The old parent repo never tracked it, so the move is a directory rename plus the marketplace path in ~/.claude/settings.json and known_marketplaces.json — which sync-plugin-cache.mjs (D053) self-heals by basename when it runs from a directory other than the registered one.

## D055 | 2026-09-16 | Worktrees live inside the repo at .worktrees/, not a sibling dir
worktrees.root now defaults to $MAPLE_MAIN_ROOT/.worktrees instead of ../<repo>-wt: a project is one filesystem path, nothing outside the checkout. maple_ensure_gitignored (generalized from the .loop-state helper) self-heals the entry on every wt-start/wt-preview/dev-burner; tsconfig/eslint/dep-cruiser exclude it. New hazard the sibling layout lacked: git clean -xffd deletes nested worktrees and follows their node_modules junctions into the main tree (D012) — blocked by bash-guard's clean-guard.

## D054 | 2026-09-16 | AskUserQuestion is the exception; ask inline and recommend
The owner's standing instruction flipped: a modal option menu stops the turn and makes him arbitrate. Default is now a plain inline question while work continues on everything not blocked by the answer; obvious calls are made, not asked. AskUserQuestion is reserved for genuinely branching decisions, and must contrast the options and mark exactly one (Recommended). Enforced by a pure Tier 0.5 in ask-gate.mjs that nudges once per question set when no single option is marked. ASK_GATE_MODALITY_DISABLE=1 opts out.

## D053 | 2026-09-16 | Plugin updates propagate via a SessionStart cache sync
A directory-source marketplace is COPIED into ~/.claude/plugins/cache/, not read live. The cache sat frozen at v0.1.0 (2026-07-27) while the repo reached v0.2.0 — every project ran July's plugin, masked by the stale ~/.claude duplicates D051 superseded (now in ~/.claude/backups/). sync-plugin-cache.mjs content-hashes plugin/ against the cache and re-mirrors on drift, driven from a ~/.claude/settings.json SessionStart hook: the plugin's own hooks.json ships inside the stale cache and cannot bootstrap itself.

## D052 | 2026-08-30 | Local Docker stacks are on-demand, never auto-start
supabase start stamps restart:unless-stopped on every container, so Docker Desktop resurrected entire stacks at every boot regardless of use (44 containers, 4 stacks, 36 running continuously, 2 stacks orphaned - 91.4GB reclaimed via image/volume/builder prune). No container carries a restart policy other than none; dstack up re-strips it after every supabase start; stack last-used = max(StartedAt,FinishedAt), idle >14d flagged by weekly /docker-audit, archived only on approval. See [[docker]].

## D051 | 2026-08-25 | Skills and session commands ship in the plugin, not ~/.claude
credential-manager lived in ~/.claude/skills and /todo /project-status /session-end /represent /review-aspect in ~/.claude/commands — machine-local, unversioned, invisible to a new machine or an adopting project. All six moved into plugin/skills/ and plugin/commands/. This narrows the user-global bucket [[standard-architecture]] describes to near-empty, by design: that bucket has no gate behind it. credential-manager was genericized to <Project>-<Service>-<Purpose> placeholders on the way in.

## D050 | 2026-08-25 | IDs are repo-global, not per-worktree
The #T/D/S allocator scanned only the current worktree's docs file and locked on a per-worktree `docs/tasks.md.lock`, so two parallel agent/<slug> sessions both issued the same id and only collided at /wt-land. Numbers now come from max(a counter in `<git-common-dir>/maple/id-counters.json`, a live `git worktree list` scan of every worktree's docs file) + 1, with the mutex moved to the same shared dir. Fails open to the old behaviour outside git. See [[standard-architecture]] and plugin/scripts/docs/lib/id-store.mjs.

## D012 | 2026-07-30 | Worktree teardown strips reparse points before deleting
git worktree remove --force follows NTFS junctions (empties the target, leaves the dir — sandbox-verified); Turbopack leaves .next/node_modules junctions targeting the main checkout's .pnpm dirs, which gutted a consuming project's node_modules 3x in 3 days. maple_remove_worktree now strips every link inside the worktree first (strip-reparse-points.ps1, a non-link-following walk); _maple_link_dir rmdirs an existing link before rm -rf. Regression: agent-wt/junction-safety.test.mjs, fast tier.

## D011 | 2026-07-25 | MapleLens lives in its own top-level repo, published private
MapleLens is a standalone git repo, not a maple-standard package - a deployable product with its own release cadence; per-app instances pin versions of it. Published as a PRIVATE repo until deployed and hardened; open-sourcing is a deliberate later call. Extraction is read-only on the source project and MapleLens stays independent of the plugin for now.

## D010 | 2026-07-25 | Docs system aligns with Google OKF v0.1
Full alignment: YAML frontmatter replaces the prose preamble (type/title/description/tags/timestamp + custom audience/authoritative_for/code fields), docs tooling reads frontmatter, index.md catalog is generated from description fields. Drift gate validates both wikilinks and markdown links. Scope: plugin docs tooling (#T13), consuming-project page migration (folded into #T5), MapleLens docs OKF-style from day one. Client-handoff use: not adopted for now.

## D009 | 2026-07-25 | First adoption target: the most active consuming project, after plugin v1
Rollout order: plugin v1 -> first consuming project adoption -> second project alignment (keeps its project-local commands) -> MapleLens first deploy -> MapleLens second deploy -> loops live on both. See [[rollout]] for per-step verification.

## D008 | 2026-07-25 | Repo layout standard: prod/dev dual checkouts
Standard assumes two checkouts of the same repo (e.g. <repo> = prod, <repo>-development = dev). /adopt-standard records this in maple.config.json layout block; the loop pack standing worktree operates against the dev checkout only. Bootstrap and loops must respect this, not assume single-checkout.

## D007 | 2026-07-25 | Loop-engineering principles baked into every loop
External verification only - the worker never grades its own homework; hard budget per loop; caught process mistakes become correction candidates queued for review, never self-applied. Loops never edit docs pages except /detect-drift scoped gaps.md append; /burn-backlog defers tasks.md checkoff to morning review.

## D006 | 2026-07-25 | Loop execution model: standing session, dev-burner branch
A standing local Claude Code session runs /loop self-paced over /dev-burner. No Telegram reporting. Loops work in an isolated worktree on a standing dev-burner branch; full gate tier before any commit lands on it; never merged without the owner explicit morning review and land.

## D005 | 2026-07-25 | Loop pack: four mid-development improvement loops
/sweep-errors (tracker triage + fix), /burn-backlog (small specced tasks), /sweep-quality (one verified improvement per cycle), /detect-drift (docs-vs-code drift to gaps.md proposals only). Target: mid-development work in consuming projects. See [[loop-pack]].

## D004 | 2026-07-25 | Error tracker generalized as MapleLens
Per-app deployed instances built from shared code extracted from a DIY tracker first built in one consuming project - design unchanged (agent-native, MCP-first, one-fetch issue context, bearer tokens, dual-send alongside free-tier Sentry). The first consuming project deploys first; the second next. See [[maplelens]].

## D003 | 2026-07-25 | v1 plugin layers, scope boundary
v1 ships: worktree lifecycle (wt-*), generic safety hooks (deny-credential-paths, scrub-secrets, bash-guard, dirty-tree-guard, ask-gate, decision-reminder, docs-sync-reminder, parallel-session-warn), docs gate + decision integrity, parameterized /heal. Project-specific hooks (eslint-fix, size-warning, build-counter) stay template/per-project side.

## D002 | 2026-07-25 | Standard delivery is a hybrid, not one artifact
The maple-standard machinery splits four ways: a Claude Code plugin (stack-agnostic commands/hooks/agents/loop pack), truly-universal bits at user-global ~/.claude, an /adopt-standard bootstrap stamping per-project files (maple.config.json, docs skeleton, CLAUDE.md skeleton), and this template repo kept as-is for greenfield projects. See [[standard-architecture]].

## D001 | 2026-07-15 | Template baseline
This project is instantiated from maple-standard: Next.js (App Router) +
TypeScript + Supabase + Vercel, quality framework enforced by mechanism
(hooks, tiered gates, CI). Framework changes are decisions — log them here.
