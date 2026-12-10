# Changelog

All notable changes to this project. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); newest first.

## [Unreleased]

## [0.42.0] - 2026-12-10

Plugin v0.42.0: a change that makes open tasks vanish from a ledger in bulk is refused.

- **No bulk loss of open tasks.** One change to a `tasks.md` may not make more than 3 open tasks vanish (absent as open, closed or cancelled), nor drop more than half of its entries (20 or more) with an open one among them. Refused at all three points with one shared function (`bulkLoss` in `check-ledger.mjs`): the pre-commit hook (`--staged`, HEAD vs staged), `ledger-guard` (Write/Edit/MultiEdit, disk vs resulting content) and `task.mjs` writes. The message lists the count, the first 20 ids and the fix. 1-3 lost open tasks pass with a warning; closing, cancelling and sweeping closed entries are never a loss; a new file, a rename and a file under 4 tasks are not checked. No override flag, and `--warn` / `hooks.ledgerGuard: warn` do not relax it. Tests in `check-ledger.test.mjs` (incl. a regression for a 330-task ledger cut to 13). `docs/ledger-flow.md`.
- **Bulk-loss rule: deleted and renamed ledgers, and the `add` path.** `--staged` now treats a deleted `tasks.md` as emptied (refused when more than 3 open tasks go with it) and compares a renamed one with its old path's HEAD content (git rename detection), so a rename that also guts the file is refused and a pure rename passes. `task.mjs add` (`allocateAndInsert` in `next-task-id.mjs`) runs the same check before it writes.
- **The installed ledger pre-commit hook no longer goes stale silently.** The stub now runs the checker through `maple-hooks/ledger-hook-run.mjs`, which prefers the newest installed plugin copy of `check-ledger.mjs` (`installed_plugins.json` under `CLAUDE_CONFIG_DIR` or `~/.claude`), then the plugin copy recorded at install time (`ledger-plugin.json`), then the embedded copy; an older plugin copy is never used, and one that does not parse falls back to the embedded copy. A new SessionStart hook, `hooks/ledger-hook-refresh.mjs` (3 second budget, fails open), rewrites a stale stub and stale copies of an existing install in the session's repo and the project's intent repo; it never installs a hook where there is none. Old stubs keep working and are replaced by that refresh, so no manual step is needed where a session starts in (or points at) the intent repo; elsewhere run `install-ledger-hook.mjs <repo>` once.

## [0.41.1] - 2026-12-10

Plugin v0.41.1: agents cannot read session inbox keys or write session message pipes.

- **Session inbox guard (#T48).** New `plugin/hooks/guards/session-inbox-guard.mjs` denies agent file tools and shells any read, copy, glob, hash or write of `<config dir>/sessions/*.json` and `*.key`, and any open of a `cc-msg` pipe or socket (`cc-msg-<hex>`, `[System.IO.Pipes]`, `net.connect` near a pipe). Listing the folder by name and prose mentions stay allowed; SendMessage is unaffected. 67 fixtures in `session-inbox-guard.json`; rules in `docs/security-guardrails.md` section 5b.

## [0.41.0] - 2026-12-10

Plugin v0.41.0: the owner can approve a production migration with a button in Telegram.

- **Owner approvals by a Telegram button, first version (#T34).** An agent files a production-migration approval request (`plugin/scripts/approvals/request.mjs request --project-ref <ref> --versions v1,v2`); the owner-started approver process (`approvals/bot.mjs`, token only through `maple-secret`) posts it to the paired approvers with Approve / Reject buttons and, on a tap by a paired Telegram id, writes the same approval the terminal command writes, with `issuedBy: "telegram:<label>"`, from the content it posted. `approvals/pair.mjs` pairs approvers interactively (6-digit code, typed `yes`). The approval validator accepts `owner-cli` or `telegram:<label>` and nothing else; what counts as approved is unchanged. `prod-migration-guard` denies agent calls that run the two owner scripts, write under `maple/approvals/`, or set `MAPLE_APPROVAL_BOT_TOKEN` / name an approval-bot-token credential; its deny message names the request command when approvers are paired. Tests: `plugin/scripts/hooks/telegram-approvals.test.mjs`, `fixtures/telegram-approvals.json`. Setup and limits: `docs/telegram-approvals.md`.

## [0.40.1] - 2026-12-10

Plugin v0.40.1: shell writes to the gate's exception files ask first, and the emergency override is closed to agents.

- **Deploy guard: shell writes to the gate's exception files ask; the emergency override cannot be run by an agent (#T35).** A shell command that writes the allowlist, decisions file, image-debt ledger or `maple.config.json` (redirect, `tee`, `sed -i`, `cp`/`mv`/`rm`, PowerShell `Set-Content`/`Out-File`/`Remove-Item`, `node -e`/`python -c`, `git rm`/`checkout <ref> --`/`restore --source`, wrapped in `bash -c` / `pwsh -Command` / package scripts) now asks the owner, like the Write/Edit tools; reads, `git add|commit|diff|log` and the gate's own scripts do not. Any non-reading command that names `emergency.mjs` is denied. New `hooks/guards/gate-exceptions.mjs`; the migration guard's reader classifier is now shared and treats an input redirect as a read. Fixtures in `gate-exceptions.json`. The same denial covers feeding either owner-only script's content to an interpreter (`cat emergency.mjs | node`, `node - < approve-prod-migration.mjs`): `shell.mjs` now tags segments with a pipeline id and exports `interpreterFed`, used by both guards.

## [0.40.0] - 2026-12-10

Plugin v0.40.0: a missing HSTS header on the live site stops the pre-deploy run in seconds, before ZAP.

- **Live header blocker (#T33).** `--live` and `blockers --live` now pre-check ZAP passive rule 10035 (Strict-Transport-Security not set) with one anonymous GET per HTTPS target before ZAP starts; a finding (ZAP's finding identity; defers to ZAP whenever an allowlist or decision entry for the rule exists on the host; 4xx/5xx probes are never flagged) stops the run as `outcome: "blockers-first"`. A network error is the reachability outcome, not a finding. Other header rules are not pre-checked. `plugin/scripts/predeploy/headers-live.mjs`; tests in `headers-live.test.mjs`.

## [0.39.2] - 2026-12-10

Plugin v0.39.2: a land tells a declined push from a moved target.

- **Land queue classifies a failed push (#T36).** Any failed `git push` used to read as "non-ff: target moved" and re-ran the whole batch (rebase + gate + push) 3 times, blaming the target even when a pre-push hook had declined. The push now runs with `--porcelain` and is classified: a confirmed non-fast-forward (the target really moved) retries as before; a declined pre-push hook, a `[remote rejected]` refusal, or any other failure stops at once (no re-gate), returns every branch in the batch as an error with the hook/remote output printed, and cleans up like the other failure paths. Tests in `land-queue.integration.test.mjs`; outcomes in `docs/quality.md`.

## [0.39.1] - 2026-12-10

Plugin v0.39.1: the gate lock runs a bare npm or pnpm on Windows.

### Fixed

- **Gate lock: a bare `npm`/`pnpm` command failed at once with exit 127 on Windows.** The direct spawn fails (the real file is `npm.cmd`) and the wrapper retries through a shell, but the dead first child's `close` event settled the run before the retry did. The wrapper now ignores that event, and records the retried child as the slot's child. Found by a consuming project's pre-push hook.

## [0.39.0] - 2026-12-10

Plugin v0.39.0: the pre-deploy gate runs its cheap blockers first.

- **Pre-deploy gate: blockers first (#T32).** The cheap blocking scanners (`gitleaks` over tree + all refs, `suppression-audit`, `actionlint`, `shellcheck`, `hadolint`, or any check with `phase: "blockers"`) now run as phase 1; a blocking finding there (after severity floor, decisions, allowlist) stops a stamping run before any long scanner starts (report `stage: "blockers"`, exit 1, no stamp). A clean run still runs every check and stamps as before; the report gains `phases`. New `run.mjs blockers [--live]`: preflight + phase 1 only, not the gate (no stamp, no report, no machine lock). The live scan now stops before ZAP on a blocking exposure-probe or exception-file finding (`outcome: "blockers-first"`). `phase` is excluded from the stamp config hash. Phases in `plugin/scripts/predeploy/phases.mjs`; tests in `phases.test.mjs`.

## [0.38.1] - 2026-12-10

Plugin v0.38.1: a land gate takes the machine lock whatever the project's gate command is.

- **`/wt-land` takes the machine-wide gate lock around a project's own gate command.** A consuming project whose `ci.tiers.<tier>` is its own script (not this repo's `ci-local.sh`) ran the land gate with a bare `eval` and never took a slot. New `maple_run_gate` (`maple-lib.sh`) runs the command under `machine-lock.mjs run`; used by `maple-land.sh --no-push` and the queue's batch/bisect gates (label `land <slug>` / `land batch of N`), and by the `/sweep-errors`, `/sweep-quality`, `/burn-backlog` gate steps. Missing node or `machine-lock.mjs` fails the land; a lock wait cap returns the batch with "gate did not run" instead of bisecting. Tests in `land-queue.integration.test.mjs` (temp `MAPLE_GATE_LOCK_DIR`).

## [0.38.0] - 2026-12-10

Plugin v0.38.0: one gate at a time across the whole machine.

- **Machine-wide gate lock (#T31).** One gate at a time across all repos on the machine (default 1 slot; `MAPLE_GATE_LOCK_SLOTS` / `~/.maple/machine.json` `gateLockSlots`): `plugin/scripts/gate/machine-lock.mjs` (module + `run -- <cmd>` CLI) takes `~/.maple/gate-lock/slot-N` with a `holder.json`, steals slots whose holder is dead, is re-entrant via `MAPLE_GATE_LOCK_HELD`, prints who holds the slot while waiting, and honours `MAPLE_GATE_LOCK_WAIT_SECONDS` / `MAPLE_GATE_LOCK=off`. Taken by `scripts/ci-local.sh`, the predeploy gate and the scheduled heavy run. A gate on a tree that already has a pass stamp skips the lock. Protocol in `docs/quality.md`.

## [0.37.2] - 2026-12-10

Plugin v0.37.2: the wait state follows the desk, and a wait on the owner is marked as one.

- **`/ticket wait --owner` and the desk wait flag.** `/ticket wait --owner "<question>"` posts `WAITING: owner: <question>`, which is what puts the wait in the owner's queue (the desk queues only waits whose text starts with `owner`); a reason already starting `owner:` is not prefixed twice. `/ticket` show now copies `waiting` / `waiting_on` / `waiting_since` from the desk into the cached wait (the desk ends a wait on a later log or a commit naming the task); an older desk without the fields leaves the cache alone. No new desk call on a hot path.

## [0.37.1] - 2026-12-10

Plugin v0.37.1: a session can say it is waiting (`/ticket wait`).

- **`/ticket wait "<on what>"`.** Posts a `WAITING: <on what>` log entry (the desk treats a ticket whose latest entry starts with it as waiting: no idle notices, pushes or keep-warm pings; any later non-`WAITING:` entry ends it). The heartbeat nudge and the Stop log-block stay quiet while waiting; `/ticket log`, `done`, a new bind or the first bound write clears it locally; `/ticket log "WAITING: ..."` is treated as a wait. #T29

## [0.37.0] - 2026-12-10

Plugin v0.37.0: a task is closed with evidence (a landed SHA, or an explicit "no code evidence" with a reason).

- **A task closes only with a landed SHA.** `task.mjs done` and `set status=done` refuse unless the task has `landed: <sha>` that is an ancestor of the target branch (`repo.devBranch`, else the remote default; checked in the code repo even when the ledger lives in an intent repo), or `evidence: none` plus a `why:` line. `done <ID> --landed <sha>` and `done <ID> --no-evidence --why "<reason>"` close in one command; a refusal names the missing field and prints the exact fix. Old closed tasks are not re-checked.
- **Ledger guard: close needs evidence.** An Edit/Write that flips a task to done without `landed: <sha>` or `evidence: none` + `why:` is denied with the same message (text level only, no git).
- **Reopening a task unchecks its box.** `task.mjs set <ID> status=open` (or any open status) on a closed task left `- [x]`, so readers still saw it as closed. The checkbox now follows the status; `set status=done` checks it.
- Land already writes `landed: <date> <short sha>` on the task; a later `done` now passes on it.

## [0.36.5] - 2026-12-10

Plugin v0.36.5: drive proof always lands in the main checkout, and drive can capture at a chosen viewport.

- **`drive --viewport` (#T25).** Presets `mobile` (375x812), `tablet` (768x1024), `desktop` (1280x720, the unchanged default size) or `WxH` (integers 200-4096); recorded as `viewport: {name, width, height}` in `proof.json` (`null` without the flag). Invalid values exit 2. Size only, no touch emulation. Docs: `docs/drive.md`, skill `drive`.
- **drive proof placement (#T30).** Proof always goes under the main checkout's top level (also from a worktree, a sub-folder, a submodule or a separate git dir; the old fallback wrote into the given folder). `.gitignore` is touched only at that top level and only when `git check-ignore` says `.maple/proof/` is not ignored; nothing is written in a sub-folder; outside git the given folder is used with no `.gitignore`. The common git dir is resolved without `--path-format`, so old git versions no longer fall back to the worktree. Tests: fixture repos (worktree, sub-folder, separate git dir) in `drive.test.mjs`.

## [0.36.4] - 2026-12-10

Plugin v0.36.4: the Jev decision log no longer dirties a checkout.

- **No more stray `.gitignore` in sub-folders.** `jev/log.mjs` wrote `.maple/` and a `.gitignore` into whatever folder its caller ran from. In a main checkout that made the tree dirty, and a desk that requires a clean tree refused to start. The log now lives at the git top level, the top-level `.gitignore` is touched only when git does not already ignore `.maple/`, and nothing is written in a sub-folder.

## [0.36.3] - 2026-12-10

Plugin v0.36.3: a hung test file fails by name, desk runs skip non-safety hooks, and `/ticket new` stops making duplicates.

- **`/ticket new` no longer makes duplicate tasks.** Creating a task on the desk (ledger add, commit, push) takes longer than the old 5 s limit; the timeout was reported as "desk not reachable", the retry created the task again, and the cache marked the desk down. The create call now waits 30 s, a timeout is reported as "the desk may still be creating the task: do not run it again, bind the task from the board", and it no longer marks the desk down. The desk client tells "no answer in time" (exit 6) apart from a network error (exit 4).
- **Per-file timeout in the suite runner (C06).** `run-suite.mjs` runs every test file under a watchdog that kills the file's whole process tree on timeout (Windows `taskkill /T /F`, POSIX process-group SIGKILL), fails the file by name (exit 124, listed in the summary), and carries on with the next file. Default 300 s per unit file and 900 s per integration file; override with `MAPLE_TEST_FILE_TIMEOUT_MS`. Test: `run-suite.test.mjs` (hanging fixture with a sleeping child). Not done: the 10-consecutive-green two-concurrent `ci:gate` proof and the jev test hermeticity.
- **Desk runs skip non-safety hooks (C28, plugin half).** With `MAPLE_DESK_RUN=1`, `hooks/run-latest.mjs` exits 0 silently for every hook under `hooks/` except `guard.mjs`, `guards/*` and `scrub-secrets.mjs`. Documented in `docs/session-tickets.md`; test: `run-latest-desk.test.mjs`. The desk side that sets the variable is built elsewhere.

## [0.36.2] - 2026-12-10

Plugin v0.36.2: three small fixes found on the first night of block mode (#T26, #T27, #T28).

- **Reap no longer prints "Aborted" for leftover dirs (#T28).** The leftover-dir check in `maple-reap.sh` used `grep -iF`, which crashes on Windows Git Bash on every call. It now compares the registered worktree list as plain lowercase text. A test covers an empty leftover dir.
- **A bad PreToolUse payload is now recorded (#T27).** `guard.mjs` still fails open when the payload does not parse, but it now prints one stderr line and appends one `pretool` / `payload-error` event to the ticket events file (when tickets are on for the project).
- **Land and start update tasks written as `T26` (#T26).** `task-fields.mjs` only matched `#T26`, but the branch keeps the ref as typed, so the task update on land (and start) said "not found in tasks ledger", most visibly for a ledger in a separate intent repo. It now accepts `T26`, `#T26` and `26`. Tests cover an intent-repo ledger set by config and by `desk.json`.

## [0.36.1] - 2026-12-10

Plugin v0.36.1: `/wt-land` works on pnpm workspaces (#T24).

- **Land gate on pnpm workspaces (#T24).** `/wt-land` linked the main checkout's `node_modules` into `.worktrees/_land` by junction; pnpm rejects that in a workspace ("workspace hoist directory is not a real directory", then `ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH`), so every land failed at the gate. `maple_prepare_land_deps` (`maple-lib.sh`, called from `maple_q_integ_new`) now runs a real `pnpm install --frozen-lockfile --prefer-offline` in `_land` when `pnpm-workspace.yaml` exists; other projects keep the fast junction. New config `worktrees.landDeps` (`auto`|`link`|`install`) and `worktrees.landInstallCommand`. A failed install aborts the land; the gate is never skipped. Test: `land-deps.test.mjs`.

## [0.36.0] - 2026-12-09

Plugin v0.36.0: owner waits must be real questions (#T22).

- **Lint.** `check-ledger.mjs` warns (never errors) when a `waits: owner` task has no `why:`, has neither an `ask:` with 2+ options (recommended first) nor `steps:`, or is done/cancelled/archived but still waits on the owner. Each warning names the `task.mjs` fix command. `(recommended)` after the label now counts. `steps:` lists parse like `ask:`.
- **CLI.** `task.mjs set <ID> --ask "<question>" --option "<label> — <detail>" ... [--step "<action>" ...]` writes `waits: owner — <question>`, the `ask:` block (first option marked recommended) and `steps:`. Doc: `docs/ledger-flow.md`. Tests: `check-ledger-owner-wait.test.mjs`.
- **Gate tests no longer fail on a busy machine.** Tests only (no product change): `concurrency.test.mjs` proves a queued check's own time by its start/end/queue timestamps instead of `ms < 2500`, and overlap by wall < summed own time; `trivy-image.test.mjs` uses latch pulls (barrier / after-N-scans) instead of racing sleeps for width and scan order; the tickets owner-question process-chain test passes when each hop is delivered with the exact payload or honestly recorded `slow`/`down` (the 1.5 s production cap is unchanged, and still asserted in-process).

## [0.35.1] - 2026-12-09

Plugin v0.35.1: session tickets no longer call a busy machine "desk down" (#T23).

- **Slow is not down.** On a loaded machine the secret wrapper (node, a PowerShell credential read, node) takes 10 s or more; the 5.5 s cap fired and `callDesk` reported "down". A spawn-cap timeout is now its own kind, `slow`, and the `/ticket` CLI says so (`plugin/scripts/tickets/lib.mjs`, `cli.mjs`).
- **The CLI waits.** Every `/ticket` call has a 45 s whole-call cap (`CLI_HARD_MS`); the session-start health check has 10 s and the session-end unbind 8 s (`plugin/hooks/tickets.mjs`).
- **Block mode keeps its teeth.** A slow session-start check no longer disarms the ticket guard for the whole session; only a desk that is really down does. One working `/ticket` call refreshes the cached desk state, and a real "down" answer records it (`plugin/hooks/guards/ticket-guard.mjs`).

## [0.35.0] - 2026-12-09

Plugin v0.35.0: drive proof survives worktrees; cwd-guard message fix.

- **Proof in the main checkout.** `drive` writes `.maple/proof/...` under the main checkout (parent of `git rev-parse --git-common-dir`), not the worktree it runs in, so reaping the worktree no longer loses it. `sha` stays the worktree's HEAD; artifact paths are relative to the main checkout; `.maple/proof/` is gitignored there. `--out <dir>` overrides the base. Test: worktree case in `drive.integration.test.mjs`. Doc: `docs/drive.md`.
- **cwd-guard message.** The block message now suggests `--dir`/`--prefix`/`--cwd` instead of a `cd` fix, because Claude Code strips a `cd` equal to the cwd, so cd-form fixes kept failing (`bash-guard.mjs`, already on main).

## [0.34.0] - 2026-12-09

Plugin v0.34.0: reusable per-app driver (D099, #T20).

- **`scripts/drive/drive.mjs`.** `drive <feature> --ref <#T..>` opens the running app (never starts a server; `--url`, `drive.url`, or localhost:3000; `--cdp` for Electron), runs the feature's steps from `docs/feature-map.md` and writes the board proof `proof.json` (app, ref, sha, env, url, capturedAt, driver, verdict, summary, steps, artifacts with sha256) plus `proof.png`, ARIA `snapshot.yml` and `steps.log` to `.maple/proof/<app>/<ref>/<capturedAt>/` (auto-gitignored). Stdout prints the same JSON, exit 1 on fail. Fill values never reach any output; screenshots mask password/email/tel inputs, filled fields and the entry's `mask:` selectors; snapshots scrub emails, phones and tokens. Playwright comes from the app's own project; auth is test-account storage state or `${ENV}` only.
- **Feature map.** Format and `plugin/templates/feature-map.md`; a missing feature fails with the instruction to add its entry, so the map grows along the way. Skill `drive`. Doc: `docs/drive.md`. Tests: `pnpm test:plugin-drive` (unit, in fast), `drive.integration.test.mjs` (real Chromium, heavy).

## [0.33.0] - 2026-12-09

Plugin v0.33.0: the correction-to-lint loop (D099, #T19): a repeated correction becomes a lint/gate rule whose message states the fix, and old bad examples get swept.

- **Capture.** `corrections/log.mjs` takes `--kind candidate|review` with `--example` and `--fix` (both required), and `--list [--status] [--kind]`. `/session-end` (reflection), `/review-aspect` and `/repeated` log candidates; nothing builds a rule unasked.
- **Rules.** `scripts/rules/new-rule.mjs` scaffolds a project-local gate rule (plain script, `maple-allow(<name>): <reason>` exemption) or an ESLint rule from `plugin/templates/rules/`, with a red/green test it runs once (rolled back on failure), a `scripts/rules/registry.json` entry, and the candidate marked built. The fix must be one line (200 chars max).
- **Cleanup.** `scripts/rules/sweep-violations.mjs` lists every existing violation as sorted `file:line: rule: fix` plus a `total:` line (`--fail`, `--type`, `--json`); `/sweep-quality` works it first.
- **Gate.** `ci-local.sh` fast step 1b runs each project rule's test and the gate-rule scan when `scripts/rules/registry.json` exists; new `test:plugin-rules` suite.
- **Audit.** Two prose rules from the CLAUDE.md template became checks in this repo: `no-blanket-eslint-disable`, `no-service-role-in-src`. Doc: `docs/correction-to-lint.md` (audit table).

## [0.32.0] - 2026-12-09

Plugin v0.32.0: session tickets work for projects with no desk of their own.

- **Shared-desk routing.** `resolveServing` (`scripts/tickets/lib.mjs`) picks the desk for a project: a registry desk rooted at the project still wins (token ref = `maplework.writeTokenRef` if set, else that desk's `localWriteCredential`); otherwise the first local desk whose `.maplelens/desk.json` `floor.sources[]` lists the project, matched by intent folder (`resolveIntent`), the source `projectDir`, or app key = intent folder name. The token ref is the serving desk's own `localWriteCredential`: a consuming project never sets `writeTokenRef`.
- **`app` on every call.** The board source key (lowercase letters and digits) goes as `?app=` on GETs and an `app` body field on POSTs (bind, new, log, done, wait, unwait, current), only when the desk's `/v1/tickets/health` lists it in `apps`. A shared desk whose health has no `apps` (older desk) or does not list the key: hooks silent, the CLI prints one line. `400 unknown_app` / `wrong_app` / `use_own_desk` are printed by the CLI; hooks fail open silently.
- **Silence.** No desk serves the project (or the desk has no write credential): SessionStart, the guard and the other hooks emit nothing (the "set writeTokenRef" nag is gone); `/ticket` prints `no desk serves this project (intent folder X)`.
- Doc: `docs/session-tickets.md`. Tests: `tickets.test.mjs` (six new shared-desk cases).
- **Ledger `ask:` fix.** Option lines at the same indent as `ask:` now count as options (deeper ones still do; before, same-depth lines silently counted 0). An `ask:` with no options is an error (added-only): "`ask:` has no options; list 2-4 `- <label> — <detail>` lines under it". `task.mjs set`/`done` keep both layouts verbatim. Doc: `docs/ledger-flow.md`. Tests: `check-ledger.test.mjs`, `task-fields.test.mjs`.

## [0.31.1] - 2026-12-09

Plugin v0.31.1: the land queue now tells a failed lander why.

- **Gate-failure log.** A red gate used to show only in the queue owner's terminal; queued members saw "failed" and `results/` stayed empty. The owner now captures gate output and writes `results/<entry>.log` (atomic, before the verdict) for the branch it returns: failing command, exit code, tip, batch members, culprit, bisect decision, last 80 output lines (`MAPLE_LAND_LOG_TAIL`), colour codes stripped, token-shaped strings masked, owner paths replaced by `<repo>` / `<git-dir>` / `<home>`. The waiting `maple-land` prints it to stdout before exiting non-zero; the log is deleted with the verdict. The culprit is still found by the existing bisect (members that pass are re-batched, so only the culprit gets a log). Doc: `docs/quality.md`, "The landing queue". Tests: `land-queue.integration.test.mjs`.

## [0.31.0] - 2026-12-09

Plugin v0.31.0: live plugin updates, so a plugin update reaches already-running sessions without a restart.

- **Launcher `hooks/run-latest.mjs`.** Resolves the newest `installPath` of `maple-standard@maple-standard` from `installed_plugins.json` (`CLAUDE_CONFIG_DIR` honoured) and runs the requested hook/script from there in-process; falls back to its own copy on any problem (missing/corrupt json, missing target, newest copy failing to load, with one stderr line). stdin/stdout/exit code pass through, deny verdicts are preserved, `CLAUDE_PLUGIN_ROOT` points at the chosen root. Never redirects a non-cache (dev checkout) copy. Overhead: about 6 ms per hook process (median of interleaved paired runs), 0.4 ms of that is resolving the newest root; cache dirs are compared by real path. `run-latest-guards.test.mjs` asserts every command and skill line gets the same guard verdict in launcher form.
- **Wiring.** Every `hooks.json` command, and every `node "$CLAUDE_PLUGIN_ROOT/scripts/*.mjs"` call in commands and skills, goes through the launcher. `deploy-guard` still exempts `run.mjs prune|doctor` in the launcher form.
- **Limits.** New hook events/matchers, `hooks.json` itself and changed command/skill markdown still need a restart; sessions started on pre-0.31.0 copies pick this up at their next restart. Doc: `plugin/README.md`, "Live plugin updates". Tests: `run-latest.test.mjs`.
- **`task.mjs add` creates a missing `## Inbox`.** Without `--section`, a tasks.md with no `## Inbox` heading used to fail. The heading is now created right before the first `##` section (after the title and any intro), or after the title when there is no section, or at the very top when there is no title or the file is empty; then the task is added there. Tests in `task.test.mjs`.
- **Default `by:` reads the real desk.json shape.** `task.mjs add` resolves the PM session from `floor.sources[]` (entry matching the intent folder, else `--app`), then `floor.pmSession`, then the older top-level `pmSession` / `pmSessionTitle` / `sessions`, then `maplework.pmSession`, else refuses. A `local_<uuid>` id is mapped to its Claude Desktop title (`%APPDATA%/Claude/claude-code-sessions/<account>/<org>/<id>.json`, `title`; override dir `MAPLE_CLAUDE_SESSIONS_DIR`); unmapped ids stay raw.
- **Owner-question mirror sends options.** When the desk's health advertises `owner_options: 1`, `POST /v1/tickets/wait` carries `options: [{label, description?, recommended?}]` (2-4 entries, labels 1-60 unique ignoring case, description <= 300, a trailing " (Recommended)" becomes `recommended: true`); a 400 retries once without options inside the 1.5 s cap. Doc: `docs/session-tickets.md`.
- **Owner-wait detail in tasks.md: `why:` and `ask:`.** Under `waits: owner — <question>` a task can carry `why:` (one line, <= 600 chars) and an `ask:` block of 2-4 `- <label> — <detail>` options (labels 1-60, unique ignoring case; details <= 300; at most one `(recommended)`). `tasksIn` parses the options into `fields.ask` (a colon in a detail is never a junk field); `problemsOf` enforces the limits added-only; `why:`/`ask:` without `waits: owner` is a warning. `task.mjs set`/`done` keep the option lines verbatim (`why` is settable). Doc: `docs/ledger-flow.md`.

## [0.30.0] - 2026-12-09

Plugin v0.30.0: every open ledger task names its owner session (D098).

- **Owner-session rule (D098).** Every open task carries `by: <session name>`; `by: owner` / `by: me` and other placeholders are refused. Enforced like D096, added violations only, by `check-ledger.mjs`, the PreToolUse `ledger-guard` and the pre-commit hook. `task.mjs add` takes `--by` and otherwise defaults to the PM session (`.maplelens/desk.json` `pmSession`, then new `maple.config.json` `maplework.pmSession`, else refuses); `task.mjs set` cannot clear `by:` on an open task. Doc: `docs/ledger-flow.md`.
- **`waits: session` accepts a quoted title.** `waits: session "<title with spaces>" — <what>` now validates (sessions are resolved by their desktop title); an unquoted id or handle (`local_...`) still works, an unclosed quote is refused.
- **`by:` multi-word.** Session names with spaces need no quotes (`by: Acme Platform Lead`); covered by a test.

## [0.29.0] - 2026-12-09

Plugin v0.29.0 (D097): ticket progress heartbeat, owner-question mirror, boot resume.

- **Heartbeat.** A session holding a ticket with no `/ticket log` for `maplework.heartbeatMinutes` (default 50) is nudged on PostToolUse and UserPromptSubmit, at most once per 10 min. Local cache only (`lastLogAt`, `lastNudgeAt`); `/ticket show` prefers the desk's `last_log_at`. New config key in the schema and `validate-config.mjs`.
- **Owner-question mirror.** `AskUserQuestion` posts the first question (192 chars, no answers) to the desk `POST /v1/tickets/wait` before it runs and `POST /v1/tickets/unwait` after; 1.5 s hard cap, fails open on any error or an older desk, one event each. hooks.json gains a PostToolUse entry (all tools) and an `AskUserQuestion` PreToolUse entry.
- **Boot resume.** `plugin/scripts/boot/`: `boot-resume.mjs` (start listed bridges not already running, write the boot marker), `boot-check.mjs` (`NOTIFY <bootAt>` once, else `OK`), `install-boot-task.mjs` (logon task `MapleBootResume`, registered through PowerShell `Register-ScheduledTask`: `schtasks /SC ONLOGON` is refused without admin). Doc: `docs/boot-resume.md`.
- **Tests.** `tickets.test.mjs` (heartbeat threshold, throttle, mirror success / 404 / timeout), new `boot.test.mjs`; the hooks.json wiring assertions were updated for the new entries.

## [0.28.4] - 2026-12-09

Plugin v0.28.4: `write-scope-guard` allows a config-declared intent ledger location.

- **Fixed.** A session hand-editing `<intentRepo>/<intentFolder>/tasks.md` got a write-scope warning when the intent repo came from `maple.config.json` `docs.intentRepo` (v0.28.3) rather than `.maplelens/desk.json`. The guard now resolves the location through the shared `resolveIntent` helper (no second parser) and allows exactly `<intentRepo>/<intentFolder>/` when `intentFolder` is set, else the whole `intentRepo`. A sibling folder in the same intent repo stays blocked; `..` and symlink escapes are still caught (resolved absolute paths, case-insensitive on Windows).
- **Unchanged.** A desk-declared `intentRepo` is still allowed whole, by the guard's own desk parse (not switched to the helper: a not-yet-existing folder could change which directory gets allowed, the v0.28.2 revert). Desk wins over config as everywhere else. An absolute `docs.intentRepo` / `docs.intentFolder` no longer widens to the repo root through the generic absolute-`docs.*` rule. `ledger-guard` (D096) is untouched and still sees these writes.
- **Tests.** `write-scope-guard.json`: config intent with folder (folder allowed, sibling folder, repo top level, `..` escape blocked), no folder (whole repo), relative repo, desk wins over config; desk-only and no-intent cases unchanged. Doc: `docs/ledger-flow.md`.

## [0.28.3] - 2026-12-09

Plugin v0.28.3: one intent-ledger resolution order for every ledger consumer, including apps that run no desk.

- **Resolution order.** (1) `.maplelens/desk.json` `intentRepo` + optional `intentFolder` (unchanged); (2) else `maple.config.json` `docs.intentRepo` (absolute, or relative to the project root) + optional `docs.intentFolder`, with each ledger file named by the basename of its configured `docs.<key>` path or the default (`tasks.md`, `decisions.md`, `gaps.md`, `goals.md`, `log.md`); (3) else the `docs.*` paths and defaults, unchanged. Resolved once in `plugin/scripts/docs/lib/intent.mjs` (`resolveIntent`, `intentLedgerPath`) and applied inside `resolveDocsConfig`, so `task.mjs` (including `--app`, which resolves its root from the MapleLens desks registry), both `next-task-id.mjs` entry points (the D###/#T/S allocator), `ledger-guard`, the drift gate, doc-search and the other `resolveDocsConfig` callers all follow it. The test-only `NEXT_TASK_ID_*_FILE` overrides still win.
- **Config.** `docs.intentRepo`, `docs.intentFolder` and `docs.goals` are accepted by the schema and `validate-config.mjs`.
- **Not changed.** `write-scope-guard` still allows only a desk-declared intent repo for direct Write/Edit; the CLIs write from their own process, so they need no change. Session tickets and `check-ledger.mjs` read no ledger paths.

## [0.28.2] - 2026-12-09

Plugin v0.28.2: `intentFolder` in the desk config, and strict arguments for `check-ledger.mjs` / `task.mjs` (#T17).

- **`intentFolder`.** `.maplelens/desk.json` may name an optional `intentFolder` next to `intentRepo`; the intent ledgers are then read from `<intentRepo>/<intentFolder>/` (one intent repo, a folder per app). Absent: unchanged. One shared helper, `plugin/scripts/docs/lib/intent.mjs`, now resolves the intent ledger files for `task.mjs` and the PreToolUse `ledger-guard`; the other consumers need no change (`check-ledger.mjs` takes explicit paths, the pre-commit hook matches `tasks.md` at any depth, `write-scope-guard` allows the whole intent repo). Doc: `docs/ledger-flow.md`.
- **Fixed (#T17).** `check-ledger.mjs --help` was read as a file path and `task.mjs --help` was an unknown command. Both now parse strictly: `--help`/`-h` prints usage (exit 0); an unknown flag prints usage (exit 2); nothing is written. Same pattern as the v0.28.1 installer.
- **Re-run the ledger installer.** `check-ledger.mjs` changed, and `install-ledger-hook.mjs --check` compares the installed copy byte for byte: run `install-ledger-hook.mjs <repo>` once in each intent repo to refresh it.

## [0.28.1] - 2026-12-09

Plugin v0.28.1: `install-ledger-hook.mjs` no longer clobbers an existing pre-commit (D096, #T944).

- **Fixed.** `--help`/`-h` was ignored and the installer overwrote `<git-common-dir>/maple-hooks/pre-commit`, the fail-closed stub that `install-hooks.mjs` writes, silently disabling the repo's own gitleaks/lint hook. Arguments are now parsed strictly before anything is written: `--help`/`-h` prints usage (exit 0); an unknown flag or a non-directory argument prints usage (exit 2). A pre-commit without the installer's marker line is never overwritten: it is moved to `pre-commit.prev` and the stub runs it first (a failure blocks the commit, a missing one fails closed), then the ledger check. `--force` over a foreign `core.hooksPath` chains that dir's `pre-commit` in place. Re-running is idempotent and never chains twice. Caveat: re-running `install-hooks.mjs` rewrites the same `pre-commit` and drops the ledger stub; re-run the ledger installer after it (`--check` flags it).

## [0.28.0] - 2026-12-09

Plugin v0.28.0: ledger flow rule (D096, owner rule 2026-12-09).

- **Ledger flow rule (D096, #T944).** Every open task needs `planned: YYYY-MM-DD`; a waiting task needs `depends: #T###` or `waits: owner|session <name>|event <x> — <what>`. Enforced by `task.mjs` (add/set refuse), `check-ledger.mjs` (validator, `--warn`, `--json`, `--staged`), the PreToolUse `ledger-guard` (edits and shell writes to `docs.tasks`), and `install-ledger-hook.mjs` (intent-repo pre-commit). Doc: `docs/ledger-flow.md`. Tests: `check-ledger.test.mjs`; new `test:plugin-docs` suite.

## [0.27.0] - 2026-12-08

Plugin v0.27.0: Telegram bridge kit (D095, owner-approved 2026-12-08).

- **Bridge kit.** `plugin/scripts/bridge/`: per-folder `bridge.json`; SessionStart hook injecting the bridge role and a first-action "bridge up" ping order; Stop hook that blocks once if the ping never happened; `watchdog.mjs` (session alive, login valid, backlog via `getWebhookInfo`, one alert per outage through the other bridge's bot plus a Windows toast, `--dry-run`); `register-watchdog.mjs` for the 10-minute Task Scheduler job. Tool search is turned off per folder with `ENABLE_TOOL_SEARCH=false`. Tests: `bridge.test.mjs`. Doc: `docs/telegram-bridges.md`.

## [0.26.0] - 2026-12-08

Plugin v0.26.0: ships D094 (session tickets: every session works under a board-task ticket, warn mode by default).

- **Session tickets (D094, owner-approved 2026-12-08).** Every session works under a board-task ticket: `/ticket T###` | `new "title"` | `log "..."` | `done` (`scripts/tickets/cli.mjs`, desk client `client.mjs` through `maple-secret` with `maplework.writeTokenRef`). `hooks/guards/ticket-guard.mjs` in the PreToolUse dispatcher gates file writes and `git commit` from a local cache (warn by default, `maplework.tickets: block` denies; desk down or unconfigured never blocks); `hooks/tickets.mjs` on SessionStart (health + bind hint), Stop (log once) and SessionEnd (unbind). New `maplework` config block (schema + validator). Tests: `tickets.test.mjs`. Doc: `docs/session-tickets.md`.

## [0.25.0] - 2026-12-08

Plugin v0.25.0: ships D093 (AWS log-read cost guard) and the chapter-end default at 380K.

- **AWS log-read cost guard (D093).** `plugin/hooks/guards/aws-log-cost-guard.mjs` in the PreToolUse dispatcher (Bash, PowerShell, MCP shells; always on, fail-open) asks for owner approval before `aws logs start-query` / `filter-log-events`, `aws logs get-log-events` / `tail` on a `cloudtrail` log group, `aws cloudtrail lookup-events` and `aws athena start-query-execution` mentioning `cloudtrail`: KMS-encrypted CloudTrail log reads are billed per event (a consuming project incurred millions of billed events). Tests: `aws-log-cost-guard.test.mjs`. Doc: `docs/security-guardrails.md` section 6.
- **Chapter-end default threshold 370K -> 380K (D092, owner set).**

## [0.24.0] - 2026-12-07

Plugin v0.24.0: ships D092 (chapter-end: context trigger, PreCompact checkpoint, `/session-end` chapter mode) and the D090 amendment (heartbeat `bye` beat on SessionEnd).

- **Chapter-end: context trigger, PreCompact checkpoint, `/session-end chapter` (D092, owner-approved 2026-12-07).** `plugin/hooks/guards/chapter-guard.mjs` (a guard in the PreToolUse dispatcher, no extra per-tool-call process; the same logic in `chapter-trigger.mjs` on UserPromptSubmit and SessionStart) injects "run /session-end now (chapter)" once per crossing of 380K context tokens, measured from the transcript's last main-chain assistant usage (within ~1% of Claude Code's own `preTokens`), per-session state in the OS temp dir, re-armed on compaction. `plugin/hooks/precompact-checkpoint.mjs` (PreCompact) always writes `.maple/checkpoints/<session>.md` (branch, commits since session start, uncommitted files, open missions from a loopback desk via `maple-secret` with the read-scope `localReadCredential` only, section dropped otherwise, last TodoWrite task); fail-open, never blocks compaction. `/session-end chapter` appends a log entry and resume note and closes nothing. Env: `MAPLE_CHAPTER_THRESHOLD`, `MAPLE_CHAPTER_DISABLE=1`. Tests: `chapter.test.mjs`. Doc: `docs/chapter-end.md`.

- **Heartbeat bye beat on SessionEnd (amends D090).** `plugin/hooks/heartbeat.mjs` is also registered on `SessionEnd`: a deliberately closed PM/lead session sends one final beat with `event: "bye"` (same payload shape, maple-secret auth, 3 s budget, same gating: configured + role listed), bypassing the throttle, never warning, failing open. Receiver contract: `bye` = pause the monitor until the next non-bye beat, so a deliberate close no longer pages. Tests in `heartbeat.test.mjs` and the dispatcher hook-count test; doc `docs/heartbeat.md`.

## [0.23.0] - 2026-12-07

Plugin v0.23.0: ships D090 (PM session heartbeat hook + `/role`, opt-in `heartbeat`) and D091 (worktree-guard denies forced / link-holding worktree removes and recursive deletes of worktree slots).

- **Worktree teardown hardening (D091, amends D012; incident 2026-12-07 in MapleWork).** A forced `git worktree remove` of the `_land` integration worktree followed its node_modules junctions and deleted the main checkout's node_modules and ~7k files. `worktree-guard` now denies, in Bash and PowerShell and through `bash -c` / `pwsh -Command` / `cmd /c` wrappers: `git worktree remove --force|-f` on any worktree path (`.worktrees/`, `.claude/worktrees/`, `_land`, `_heavy-*`, configured `worktrees.root`, a path holding or being a link, or one that cannot be resolved statically); any remove of a worktree that holds a link; and `rm -rf` / `Remove-Item -Recurse` / `rmdir /s` / `rd /s` of a worktree slot, the worktrees dir, or `slot/*`. The message names `/wt-reap` (`maple_remove_worktree`) as the safe path. `link-guard` now also recognises `//s` and `//q` cmd switches. Land script paths (trap/abort, signal, success, stale `_land` self-heal) already route through `maple_remove_worktree`; new real-junction tests (`junction-safety.test.mjs` d/e/f) prove the main node_modules survive each. Guard fixtures + `setup.links` in `worktree-guard.json` / `guards.test.mjs`.

- **Session heartbeat beta: `/role` and a heartbeat hook (opt-in via `maple.config.json` `heartbeat`, D090, owner-approved 2026-12-07).** The owner-only `/role <pm|lead|nested|steward> [label]` has a session declare its role (`scripts/heartbeat/role.mjs` upserts `{sessionId, role, label, cwd, ts}` into `<main checkout>/.maple/session-roles.json`). `plugin/hooks/heartbeat.mjs` (SessionStart, UserPromptSubmit, Stop) sends, for sessions whose role is in `heartbeat.roles`, at most one beat per `minIntervalSec` to the configured MapleLens heartbeat monitor (`{monitor, sessionId, project, role, label, ts, event}`, Bearer token injected by `maple-secret` into `scripts/heartbeat/send.mjs` as `HEARTBEAT_TOKEN`, never read by the hook). 3 s budget, fail-open, one `systemMessage` per session after 3 consecutive failures, events in `.maple/heartbeat-events.jsonl`. Inert without the config key. Schema + validator + tests (`heartbeat.test.mjs`). Doc: `docs/heartbeat.md`.

## [0.22.0] - 2026-12-07

Plugin v0.22.0: ships D087 (fast lane per deploy target), D088 (claimed-green beta) and D089 (proactivity beta), so consuming projects' config validation accepts `predeploy.fastLane.targets`, `claimedGreen` and `proactivity`.

- **Proactivity beta: `/repeated`, `/syscheck` and a postpone-guard Stop hook (opt-in via `maple.config.json` `proactivity`, D089, owner-approved 2026-12-07, review about 2026-12-14).** (A/B) Two owner-only commands (`disable-model-invocation`): `/repeated` (a problem keeps coming back) and `/syscheck <what>` (make it a systematic CI check) tell the session to diagnose, SUGGEST one deterministic check (type, CI tier, location, exact assertion, red/green proof), log it and wait for the owner's approval before building; `plugin/scripts/corrections/log.mjs` appends `{id, ts, sessionId, kind, problem, suggestedCheck, status}` to `<main checkout>/.maple/corrections.jsonl` and, with `--status built|rejected --check <path>`, closes the row. (C) `plugin/hooks/proactivity.mjs` (Stop) flags EN/HE deferral language (later, next session, follow-up, for now, בהמשך, אחר כך, ...) unless the message has a `[gate: owner|prod-deploy|recordings|live-calls|customer-data|cost|secrets|ui-ux|feature]` tag or a `[remind: <when> | <what>]` marker (Asia/Jerusalem); warn or block once (never when `stop_hook_active`); valid markers append deduped reminders to `.maple/reminders.jsonl` and every check logs to `.maple/proactivity-events.jsonl`, both under the main checkout so all worktrees share them. `plugin/hooks/reminder-delivery.mjs` (SessionStart + UserPromptSubmit) injects due reminders as `additionalContext`, re-delivering unacknowledged ones at most every 2 hours; `plugin/scripts/reminders/cli.mjs list|done|snooze`. Optional `proactivity.board` POSTs new reminders to `<url>/v1/missions` using only `MAPLELENS_WRITE_TOKEN` from the env. No key = inert; every error fails open. Schema, `validate-config.mjs`, dispatcher hook-count test updated. Docs: `docs/proactivity.md`. Tests: `proactivity.test.mjs` (20), `corrections.test.mjs` (5), config test (+1).

- **claimed-green Stop hook (BETA, opt-in via `maple.config.json` `claimedGreen`, D088, owner-approved 2026-12-02, review 2026-12-09).** New `plugin/hooks/claimed-green.mjs`, registered as a `Stop` hook. When the last assistant message claims a listed gate is green (green/pass/passed/passing/exit 0/all checks/ירוק/עבר/עברו within 60 characters of the gate name, simple negations ignored) it compares the claim with the gate ledger (`.maple/gate-runs.jsonl` rows `{gate, head, exit, ts, logPath, cwd}`): latest row on the current HEAD, `verified` / `mismatch` / `no-run`. Every claim is appended to `.maple/claimed-green-events.jsonl`; `warn` mode shows a `systemMessage`, `block` mode blocks once (never when `stop_hook_active`). No `claimedGreen` key = inert; every error fails open. Schema and `validate-config.mjs` know the block. The plugin predeploy runner (`run.mjs`) appends its own ledger row after a full run when `gates` includes `predeploy` (`claimed-green-ledger.mjs`; never alters exit code or output, write errors ignored). Schema: `claimedGreen` requires `mode` and `gates`. Docs: `docs/claimed-green.md`. Tests: `plugin/scripts/hooks/claimed-green.test.mjs` (14), `plugin/scripts/predeploy/claimed-green-ledger.test.mjs` (5), a validator case in `config.test.mjs`.

- **Fast lane per deploy target (opt-in `predeploy.fastLane.targets`, D087; amends D076).** `targets: { "staging": "default", "production": "owner-only" }` gives each target a mode: `default` (a routine permit), `owner-only` (the permit must carry the owner's approval, `fastlane-cli permit --target production --owner-approved "..."`), `off` (unlisted targets too). The target comes from the deploy guard: a `deployGuard.patterns` entry may carry `target: "staging"` (`deployTarget` in `deploy-guard.mjs`; refines the built-in match of the same segment; unlabeled, built-in-only, prod-branch push, disagreeing labels or any production segment = production; `verify.mjs --target`). Permits (`permit.json` / `permit-<target>.json`), debts and rollback records are per target, so a staging debt never blocks a production deploy and never vouches for one: production still needs the full heavy + predeploy stamp for its own exact HEAD unless an owner-approved production permit exists. A staging debt still blocks further staging fast lanes and shows in `status` (`debts[]`, most urgent in `debt`/`action`, exit 10/11). Allow/deny lists and the rules hash stay shared (migrations denied on every target); `targets` and a pattern's `target` are not hashed into stamps. `targets` absent = the old single lane, unchanged (untargeted debts block every target). Schema, `validatePredeploy`, `/fast-lane`, docs/predeploy-gate.md updated. Tests: `fastlane.test.mjs` (+5), `fastlane.integration.test.mjs` (m1-m11, incl. the staging-debt-never-reaches-production invariant).

- **Security guardrails, quick wins (plugin v0.21.0, D079-D086, design in `docs/security-guardrails.md`).** One `security` block in `maple.config.json` (`mode`, `enforceAfter` at most 30 days out, per-control `controls`); no block = every configurable control warns, and from `enforceAfter` it enforces by itself (`hooks/guards/security-mode.mjs`; warn hits logged to `<git-common-dir>/maple/security-log.jsonl`, never values). (1) **MCP bypass closed:** `mcp__*__PowerShell` and `run_in_terminal` go through every shell guard as PowerShell; MCP `FileSystem` credential paths, secret registry hives and clipboard reads are denied (`mcp-surface-guard`, fails closed); every MCP tool's input (nested too, e.g. browser_batch) is checked for credential paths and `file:` URLs, so the browser pane, browser extension uploads and scrapers cannot open `.env`; `scrub-secrets` covers every MCP tool's output (structured content scrubbed in place). Warn-mode hits: `scripts/secrets/warn-report.mjs`, shown by `/project-status`. (2) **Credentials (D085):** `scripts/secrets/maple-secret.mjs run --env NAME=<Target> -- cmd` is the only retrieval path: value in the child env (or a no-BOM temp file) only, exact value plus base64/url/JSON forms redacted from output; `credential-store-guard` denies Get-StoredCredential, GetNetworkCredential, CredRead, PasswordVault, SecureString-to-plaintext, cmdkey writes and similar in every shell; credential-manager skill rewritten. (3) **Secrets:** `secret-shell-guard` denies printing secret-named variables, environment dumps, credential-printing CLIs (gh auth token, gcloud print-access-token, aws sts, op read, ...) and credential files beyond `.env`; `secret-write-guard` scans what Write/Edit/MultiEdit/NotebookEdit and MCP file writes add against the one shared catalog (`hooks/secret-patterns.mjs`, also used by the scrubber), warns on high-entropy literals, always denies scripts that call the credential store; pre-commit runs `gitleaks git --staged --redact` (`scripts/prepush/precommit-secrets.mjs`, vendored by projects). (4) **Package add (D080):** pnpm/npm/yarn/bun/pip/uv/poetry adds, bare names included, are checked for OSV vulnerabilities, 7-day release age, weekly downloads, first-publish age, deprecation, registry 404 and typosquat distance to the top-5000 names, cached under the user cache dir, fail open on network errors. (5) **Necessity (D086):** a new direct dependency needs a `deps-ledger.json` entry (why / existing / alternative; dev deps why only); the hook lists existing direct deps and capability overlap from a static map; the ci:fast dep check fails an unrecorded addition. (6) **Cooldown (D079):** pnpm `minimumReleaseAge: 10080`, Dependabot weekly with `cooldown.default-days: 7`. `/adopt-standard` plants the block, the pre-commit step, the ledger and the cooldowns. Not built yet: prod-config localhost guard, `prod-localhost` preset and live CORS probe, lockfile-integrity presets, weekly live re-scan (D084).

- **Live scan: wait for origin readiness, and keep per-finding URLs (plugin v0.20.4).** (1) A target may declare an optional `readyPath` (e.g. `/readyz`); before the active scan the plugin polls `<origin><readyPath>` with the scan's own auth headers until it answers HTTP 200 for 30 s in a row (up to 10 min). A target that never gets there records `target-not-ready:<id>` (blocking, outcome target-down, debt stays): never a pass. Fixes scans that ran against 52x edge pages while a VM was still booting (HSTS-missing x5). No `readyPath` = unchanged behaviour. (2) Each ZAP finding in the kept live-scan record now carries `uris` (de-duplicated instance URLs, max 50), scrubbed like the kept log and report (credential-looking query values and injected values redacted), so a blocking finding can be traced after the workspace is pruned.

- **Live scan: kept ZAP log and report are scrubbed of secrets (plugin v0.20.3, security).** ZAP can echo failed-auth request headers into its container log and JSON report, which are kept under `live-scans/`. `predeploy/scrub.mjs` now replaces every injected credential value, Authorization/Cookie/Set-Cookie/Access headers and JWTs with a redaction marker before either file is written (findings and verdicts are parsed from the unscrubbed report, so results are unchanged). Same scrub as a consuming project's `live-scan-auth.mjs`.

- **Predeploy allowlist: overlapping rows no longer shadow each other (plugin v0.20.2, bug fix).** `applyAllowlist` used the first matching row and marked only it used, so a broad row listed before a narrower one made the narrower row "allowlist-unused" (round r4q). Now every matching row counts as used and the finding is attributed to the most specific match (longest location), independent of file order.

- **A production-branch push is not a deploy for live-scan debt when the project says so (opt-in `predeploy.deployGuard.prodPushIsDeploy: false`, plugin v0.20.1, D078; amends D060/D066).** The guard's `prod-branch-push` hit wrote a deploy-ledger record, which created live-scan debt and forced a ~30-50 min scan per release even in projects where the push deploys nothing (a consuming project: every Pages project is direct-upload). With the flag false the push is still verified against the stamp, but only the ledger record is skipped; real deploy commands are always recorded. Default true, so other projects are unchanged. Tests: `plugin/scripts/hooks/prod-push-ledger.test.mjs`.

- **Heavy stamp carry-over (opt-in `gate.heavyCarryOver`, plugin v0.20.0, D077; amends D060/D066).** Late in a release round the only fix is often data (a ledger row, a check timeout), and the new sha needed a full heavy rerun. New `plugin/scripts/gate/heavy-carry-rules.mjs` (exact-path allow-list, key-path matcher `a.b[*].c` / `[id=x]` / `[n]`, structural JSON diff, `validateGate`) and `heavy-carry.mjs` (`carryEligibility`, `verifyCarryRecord`; git with replace objects off and redirecting `GIT_*` scrubbed). `gate-cli carry [--check]` writes `heavy-pass/<HEAD>.json` with `via: "carry"`, `carriedFrom` (the nearest first-parent ancestor with a REAL heavy record; carries are never origins), `paths`, `configKeys`, `who`, `carriedAt`, and `at` = the origin's time, only when the cumulative `git diff --raw` origin..HEAD is in-place edits of listed top-level `.json` files plus scalar `maple.config.json` changes at listed `predeploy.` keys, the `gate` block is unchanged, the tree is clean, HEAD has no real record and no unpaid gate debt. `heavyPassFor` (used by `verifyPromotion` and the fast lane) re-verifies a carry record from git at every check and ignores its own claims; `lastHeavyBase`, `has-stamp` and `heavy-run.mjs` treat it as no heavy run (the scheduled run still runs; a stampless run over a carry is `partial`). Carry never pays gate debt; predeploy is never carried. Schema + `validate-config.mjs` know `gate.heavyCarryOver`. The deploy guard allows `gate-cli carry` and keeps denying hand-written heavy-pass records (9 new fixtures). Tests: `heavy-carry.test.mjs` (15), `heavy-carry.integration.test.mjs` (6), one new `heavy-run.integration` case.

- **Predeploy: the live-scan-debt block now names the remedy.** Every live-scan-debt message (guard, `verify.mjs`, preflight) states the exact command to run, `node "$CLAUDE_PLUGIN_ROOT/scripts/predeploy/run.mjs" --live`, and that it runs against the live deployment after the previous deploy. Message text only.

- **Fast lane: deploy first, enforce after (opt-in `predeploy.fastLane`, plugin v0.19.0, D076).** New `plugin/scripts/predeploy/fastlane-rules.mjs` (glob matcher, built-in deny list, `classify`, `validateFastLane`, `rulesHash`), `fastlane.mjs` (`permit`, `verifyDeploy`, `applyDeploy`, `status`, debt ledger under `<git-common-dir>/maple/predeploy/fast-lane/`), `fastlane-cli.mjs` (`check|permit|status`; status exit 0 clear / 10 owed / 11 overdue, `--json` carries `action.run` / `action.on`) and the `/fast-lane` command. A diff from the nearest fully stamped commit that touches only `fastLane.allow` paths, none on the baseline deny list (migrations, infra/deploy, auth/RLS, edge functions, manifests and lockfiles, CI/gate config, secrets, submodules, symlinks) or `fastLane.deny`, with the gate tier green on the tree, a clean pushed HEAD, no unpaid gate debt and a clean gitleaks scan of the diff, earns a short-lived permit. `deploy-guard` and `verify.mjs` now decide through `verifyDeploy`: a permitted deploy records ONE debt (heavy + predeploy owed within `deadlineHours`, default 12; ledger entries carry `lane`); while it is open every other deploy is refused unless it is a fully stamped commit containing the indebted one (pays it) or a rollback to its stamped base (closes it). Overdue keeps deploys blocked and prints both ways out; nothing is rolled back automatically. `fastLane` is excluded from `configHash`, so opting in invalidates no stamp; the schema and `validatePredeploy` know the block. Tests: `fastlane.test.mjs`, `fastlane.integration.test.mjs`.

- **Predeploy gate: real check concurrency, parallel image prepare, fail-fast preflight (plugin v0.18.0, D075).** (1) Every tool call inside a check used `spawnSync`, which blocked the event loop, so `predeploy.concurrency` was serial in practice and async checks' times included all the waiting (a consuming project audit: "advisors 29 min" for a 6 s check). New `proc.mjs` `spawnAsync` is a drop-in for `spawnSync` (same result shape; `ETIMEDOUT` / `ENOBUFS` semantics; utf8; stdin input); command checks, terraform, hadolint, snyk, gh-alerts, trivy-image, the stack-exposure build and the remote leg's `gh`/`git push` all use it. On a Windows timeout the whole tree dies (an MSYS `/proc` sweep for Git-Bash-forked jobs, then `taskkill /T /F`); spawnSync killed only bash. `runCheck` moved to `check-runner.mjs`; the report gains per-check `startedAt` / `endedAt` / `queuedMs` (`ms` is now the check's own time) and a run `timing` block; progress lines print in completion order (the table stays in config order). (2) `trivy-image` (moved to `trivy-image.mjs`) prepares images (`pull`/`build`/`save`) `options.concurrency` at a time (default 3, 1..16, else `misconfigured`); `trivy image` runs one at a time behind a process-wide `TRIVY_LOCK` (single-writer cache), which any other check needing the `trivy` tool (trivy-fs) also holds for its run, so the two never collide under concurrency; findings keep image order; each tarball is deleted after its scan; per-image prepare/scan seconds are notes. (3) `gate-preflight.mjs` + `run.mjs preflight`: the gate's own fast verdicts first (seconds): dirty tree, the exception files' static verdicts (one `structuralFindings()` now shared with the gate body), image-debt pin checks, live-scan debt (full runs), candidate pushed / HEAD attached (`candidateOnRemote`, extracted from `remote.mjs`), a matching self-hosted runner online unless a green run for the sha is reusable (`runnerProbe`; unknowable cases only warn), preset tools / Docker / preset credentials (through the gate's severity floor, decisions and allowlist; a plain command check's declared `tools` only warn, since the gate never resolves them). A stamping run that fails it stops there: exit 1, a `stage: "preflight"` report, no scanner started; subset / `--allow-dirty` runs treat it as advisory; `--rebaseline-image-debt` skips the exception-file and remote verdicts. `doctor` and preflight share `checkNeeds()`. Tests: `concurrency.test.mjs` (11), `trivy-image.test.mjs` (6, fake docker/trivy), `preflight.test.mjs` (14); `e2e` / `imagedebt` integration suites updated for the early stop. Builds on the unlanded `agent/trivy-result-cache` 2e96e0c idea (its result cache is not included).

- **prod-migration-guard: production Supabase migrations need an owner-issued, per-version approval (plugin v0.17.0, D074).** 2026-10-04 a cloud agent ran a raw `supabase db push` against prod and applied 11 unapproved migrations; deploy-guard's stamp proves the gate passed, not WHICH migrations ship. New guard `plugin/hooks/guards/prod-migration-guard.mjs` (Bash, PowerShell, Write, Edit, MultiEdit; runs before deploy-guard; fails closed on internal error / deadline for migration-shaped commands). Triggers, per parsed segment and through `npx` / `pnpm dlx` / `bunx` / `yarn` / `bash -c` wrappers: `supabase db push`, `migration up`, `migration repair`, and `db reset`; plus wrappers: package.json scripts (`npm|pnpm|yarn|bun [run] <script> [-- args]`, nested), the generic token rule (`npm run sb -- db push`, `node scripts/sb.mjs db push`: `db push|reset` / `migration up|repair` after any non-git, non-prisma binary), and wrapper scripts named `db-push.sh` / `apply-migrations.sh` (bash/sh/source/direct; judged as a default `db push`, so they need an approval covering every local migration >= min(approved)). A raw `supabase db push` is now covered here too, not only by deploy-guard's stamp. Target is PROD unless it is provably local or dev: `--db-url` to anything but localhost / 127.0.0.1 / [::1] / host.docker.internal (a `?host=` override or an unresolved `$VAR` counts as remote), `--project-ref` not in `supabase.devProjectRefs`, or `--linked` / the CLI default (db push and repair default to the linked project; `migration up` and `db reset` default to LOCAL, verified against the CLI help) whose `supabase/.temp/project-ref` is in `prodProjectRefs`, not in `devProjectRefs`, or unknown. `--local` and `--dry-run` pass. A prod target needs `<git-common-dir>/maple/prod-migration-approval.json` (`{projectRef, versions[], issuedAt, expiresAt, issuedBy:"owner-cli"}`): unexpired, same project ref, and for db push / migration up every local `supabase/migrations` file at or after min(approved) approved (`--include-all`, `--include-seed`, `--include-roles` always refused); for repair every named version approved; remote `db reset` always refused. The owner issues it with `node plugin/scripts/predeploy/approve-prod-migration.mjs --project-ref <ref> <version>... [--ttl-minutes 30]` (needs a TTY and a typed ref confirmation; default TTL 30 min, max 240; not consumed by use). The guard denies any tool call that runs that script or writes / edits / moves / deletes `.git/maple/prod-migration-approval*`, and every deny message prints the exact issuing command with the versions filled in. `mcp-guard` already denies `apply_migration` / `execute_sql` writes on a prod or unlisted ref (re-verified, unchanged). Tests: `fixtures/prod-migration-guard.json` (about 190 dispatcher cases) and `prod-migration.test.mjs` (23 unit cases); `guards.test.mjs` gained `setup.approval`. Limits: covers only sessions running this plugin (not a cloud agent without it, nor another tool or a human shell); an obfuscated string or a script file that shells out to supabase (`node x.mjs`) is not parsed (package.json scripts ARE followed: `pnpm|npm|yarn|bun [run] <script>`, nested, with appended args); a `supabase link` / write to `.temp/project-ref` earlier in the SAME command makes the linked target unknown (denied); the min(approved) rule assumes older local files are already applied, so the approval must name ALL versions `supabase migration list --linked` shows as pending.

- **`gate-cli attest` resolves its coordinator URL from three sources (plugin v0.16.1, D073).** Callers have no `OFFICECI_URL` in their environment and the guard denies setting it inline. Order: the real process `OFFICECI_URL`; Windows Credential Manager target `officeci-url` (password field = URL, same reader as the token); `officeci.url` in the repo's maple.config.json (schema + `validate-config.mjs` know the key). The result must be http(s). No flag can supply it, the guard still denies an inline `OFFICECI_URL`/`OFFICECI_TOKEN`, and the token is never printed. attest.test.mjs: 32 cases (each source, precedence, none found, invalid URL) against the local HTTP stub.

- **Write-scope guard + read-only `maple-reap --dry-run` (plugin v0.17.1).** (1) `plugin/hooks/guards/write-scope-guard.mjs` (PreToolUse, via `guard.mjs`): Write/Edit/MultiEdit/NotebookEdit and Bash/PowerShell `>`, `>>`, `tee` targets outside the session repo (git common-dir root, so every worktree counts) are flagged; allowed: the repo, OS temp, `~/.claude`, `hooks.writeAllow`, and dirs the project declares (absolute `docs.*` paths, `.maplelens/desk.json` `intentRepo`). Mode `hooks.writeGuard` = `off|warn|deny` (default `warn`: allow + notice; env `MAPLE_WRITE_GUARD` overrides per session). No git subprocess, fails open. Shell `redir` words now carry `>` vs `<`. Needs `NotebookEdit` added to the `hooks.json` PreToolUse matcher to see notebook edits. (2) `maple-reap.sh --dry-run` is strictly read-only (no `git fetch`, no `git worktree prune`; lists what prune would drop); new opt-in `--include-pi` reaps merged `pi/*` worktrees + branches children-first through the same fail-closed guards. Tests: `write-scope-guard.json` fixtures, `reap-dryrun.integration.test.mjs`.

- **`gate-cli attest`: a verified second path to a heavy / predeploy stamp (plugin v0.16.0, D073).** `gate-cli attest [--kind heavy|predeploy] --sha S --officeci-job J` (`plugin/scripts/gate/attest.mjs`) imports a tier pass that ran on an OfficeCI runner. It reads the job (`GET /api/jobs/<id>`) and its SSE log (`/stream`) with a Bearer token from `OFFICECI_TOKEN` or Credential Manager (`officeci-attest`, then `officeci-owner`; never printed) and requires: `state=passed`, `exitCode=0`, `attempts=1` (a retry re-fetches the ref), the job's `repo` equals this repo's `origin`, the tier's success line (heavy: `heavy passed - fast + gate additions + live RLS/pgTAP + audits green.`; predeploy: `STAMP ISSUED` with every check `blocking=0`, no `--live`/`--check`/`--allow-dirty`), and every `officeci-sha <40-hex>` line equal to `S` (optional `officeci-tree` must match `S`'s tree). Only then it writes the normal heavy-pass record (and pays covered debt) or the predeploy stamp (72h from the job's `updatedAt`, bound to this checkout's hashes, `S` must be a clean HEAD) with `who=officeci:J`, `via=attest`; any failure exits 1 and writes nothing. `deploy-guard` keeps blocking hand-written stamps and `gate-cli stamp|pay`, allows `attest`, and denies an `attest` that sets `OFFICECI_URL`/`OFFICECI_TOKEN` inline (fake coordinator). `attest.test.mjs`: 29 cases against a local HTTP stub of the coordinator; 4 new guard fixtures. Docs: `quality.md`, `predeploy-gate.md`.

- **dep-freshness guard compares against the newest *cooled-down* release, not npm `latest` (plugin v0.15.3).** A consuming project, 2026-11-03: `npm i -g supabase@2.120.0` was denied as "behind the latest release (3.0.0)", but 3.0.0 was published that day and the project's `.npmrc` `min-release-age=7` forbids adopting it, so no version was allowed. `readMinReleaseAge` (`registry.mjs`) now reads the cooldown from every source the package managers honour - `pnpm-workspace.yaml` `minimumReleaseAge` (min), `.npmrc` `minimum-release-age` (min) and `min-release-age` (days), strictest wins - and the bash install-guard and the ci:fast `check-dep-freshness` gate both use it (single code path: `fetchEligibility` + `judgeDep`), so they cannot disagree with each other or with npm/pnpm. Verdicts: the newest cooled-down version (or any in its major) is allowed; an older major is denied naming that version and the cooldown ("behind the newest release that has passed this project's 7-day release-age cooldown (2.120.0)"); an exact pin of a release still inside the cooldown is denied with its clearing date (new `cooling` status, gate fails it too); ranges are not date-checked. Global installs (`-g`) stay IN scope: they are not repo dependencies, but the failure D064 targets (a version written from memory) is identical, and the cooldown is the owner's supply-chain posture; npm applies the project `.npmrc` to `-g` too, and outside a project (no cooldown) the comparison is against `latest`. Registry unreachable / bad answer / no release old enough: unchanged, allowed with a `could not verify` warning (guard) or a failing gate. 26 new cases in `deps.test.mjs` with a mocked registry.

- **trivy-images decision scopes no longer embed the scanned tar path (plugin v0.15.2).** An OS-package finding's location was the tar's full trivy target (native: `<git dir>maplepredeploy
uns<sha>outimage-x.tar (debian 12.15)`; docker: `/out/image-x.tar (debian 12.15)`), so a decision could never match across runs or modes. It is now `image-<name>.tar (<os>)` in both modes, e.g. scope `image-freeswitch.tar (debian 12.15)#libc6@<ver>`; in-image targets (`usr/lib/x/package.json`, `Node.js`) keep their `<image>: ` prefix. New `imageFindingLocation` (`imagedebt.mjs`); image-debt keys are unchanged (`stableTarget` also accepts the bare form); `trivy-fs` is untouched. Existing scopes that embedded a path must be rewritten to the new form.

- **predeploy osv-scanner reads `go.mod`, not `go.sum` (plugin v0.15.1).** The lockfile match passed every `go.sum` to `-L`; osv-scanner has no extractor for it ("could not determine extractor") and the scan failed. Now `go.mod` (exported `OSV_LOCKFILE` in `catalog.mjs`, regression test in `unit.test.mjs`). No other scanner depended on `go.sum` (trivy scans the tree; `npm-audit` / exposure use `package-lock.json` / `pnpm-lock.yaml` only).

- **`/prune-sessions` keeps the desktop sidebar readable (plugin v0.15.0).** `plugin/scripts/sessions/prune-sessions.ps1` archives Claude Code
  desktop session cards whose last activity is older than `-Days` (default 7). Dry run is the default: it prints `total / active / stale /
  protected / to archive` plus every candidate's age and only writes under `-Apply`, which first zips the store to `~/.claude/backups/sessions`
  (`-KeepBackups`, default 5). `-List` reports the active sessions with no cutoff logic. A card lives at
  `%APPDATA%\Claude\claude-code-sessions\<installId>\<workspaceId>\local_<sessionId>.json` and leaves the sidebar when `isArchived` is true, so
  the script flips that one field with a targeted string replace (the rest of the card, including its large `enabledMcpTools` map, stays
  byte-identical) and writes UTF-8 **without a BOM** - the app silently drops a card whose JSON starts with one. Transcripts under
  `~/.claude/projects/` and the `memory/` folders beside them are never read or written. `~/.claude/session-prune.json` pins sessions that must
  survive any age (`protectSessionIds`, `protectTitles` exact, `protectTitlePatterns` / `protectCwdPatterns` regex); a malformed file warns and
  falls back to no protections. Caveat: the running app holds the sidebar in memory and can rewrite a card it currently has loaded, so a session
  open during a sweep may come back un-archived - restart the app, then re-run.

- **link-guard: no install into, or recursive delete through, a linked node_modules (plugin v0.14.1).** A consuming project, 2026-10-09:
  the main checkout's `site/node_modules` was found empty. Worktrees junction every `worktrees.nodeModulesDirs` entry (there: 11,
  `site` included) to the main checkout, and agents ran `(cd site && npm ci)` inside worktrees — the exact command a consuming project's
  ci-local preflight printed. `npm ci` deletes every entry of the `node_modules` it installs into before reifying
  (npm `lib/commands/ci.js`), so each run emptied main's install through the junction and an interrupted or failed one left it empty.
  New PreToolUse guard `plugin/hooks/guards/link-guard.mjs` (Bash + PowerShell, lstat only): denies `npm|pnpm|yarn|bun`
  `ci/install/add/remove/update/prune/dedupe/link` (aliases included, `--prefix`/`-C`/`--dir` honoured, `-g` exempt) when the
  target dir's `node_modules` or a workspace member's is a junction/symlink, and `rm -r` / `Remove-Item -Recurse` / `rmdir /s` /
  `rimraf` on a path inside one (or the link itself). The deny names both safe paths: install in the owning checkout, or drop only
  the link (`cmd //c rmdir <link>`) and install fresh. Opt out: `hooks.bashGuard.linkGuardEnabled=false` (schema, validator,
  README). Regression test with real junctions: `plugin/scripts/hooks/link-guard.test.mjs` (27 cases, asserts the targets are
  untouched).

- **Stack-exposure standard, enforced by the pre-deploy gate (plugin v0.14.0, D072).** From a consuming project's 2026-10-08 audit: its
  login page preloaded 82 app chunks and an anonymous crawl fetched 220 files / 5.9 MB naming exact library versions, the whole
  inlined `import.meta.env` (commit SHA, internal hostnames, dev flags), Tailwind's banner and a dev-only route. New preset
  `stack-exposure` (`plugin/scripts/predeploy/exposure.mjs`): builds each configured surface and fails on served source maps,
  sensitive files (.env, package.json, lockfiles, .vite manifest), `/*!`/`@license` banners, inlined env objects, the candidate SHA,
  lockfile package versions next to their names, non-hash asset names, dev routes, forbidden strings and an over-budget static login
  graph; plus nginx blocks without `server_tokens off` and express without an x-powered-by disable in the tracked tree. Findings are
  one per rule + surface + key (location = surface dir, resource = package/key), so an unavoidable item is one decision-backed entry.
  Live half (`exposure-live.mjs`), run anonymously by `predeploy-gate --live` before ZAP: versioned `Server`, `X-Powered-By`,
  version headers (or the SHA in any header), `Via` versions, server banners / stack traces / framework default errors in bodies
  (target URL, `/__maple-exposure-probe`, configured probes; call-origination paths refused), optional anonymous login crawl with
  file/byte budgets, `allowCode`, app markers and the bundle text rules. **Required by default** (`exposure-unconfigured`): adopters add
  the check or set `predeploy.exposure.optOut.bundle|live { decision, why }` with a D### from their own ledger (verified; missing =
  blocking). Config: `predeploy.exposure` (validated in `exposure-config.mjs`, schema JSON, plugin README). Tests:
  `exposure.test.mjs` (15 unit), 3 new e2e cases; gate integration fixtures opt out via a fixture decision.

- **Adopted shell files parse under semgrep (plugin v0.13.10).** semgrep's bash grammar rejects several valid constructs, and an adopter's predeploy
  gate counts an unparseable file as a `semgrep-error` finding. a consuming project hand-fixed its vendored `prepush-lib.sh` and every
  re-sync of the canonical file reverted it. The canonical `plugin/scripts/prepush/prepush-lib.sh` and the template `scripts/ci-local.sh` now use the parseable
  forms, behaviour unchanged: multi-line `case..esac`; `$_PP_NL` instead of `$'
'` in patterns; `_pp_dec` instead of `10#`; heredocs before `}` replaced by
  process substitution; no `<...>` inside `${v:-}`; `pp_sleep`'s read-write FIFO open goes through `eval` (semgrep has no `<>`; no fork-free non-eval spelling exists).
  The only visible text changes: the "no push range" FULL reason and the `<no base>` summary label lose their angle brackets. **Adopters can re-sync**: copy the plugin's
  `prepush-lib.sh` over `scripts/lib/prepush-lib.sh` (keep byte-identical) and re-copy the template `ci-local.sh` (or port its two `case` blocks and the `<merge-base>` text).
  Regression tests in `plugin/scripts/prepush/`: `semgrep-parse.test.mjs` (fast static guard for the known-bad forms) and `semgrep-parse.integration.test.mjs`
  (heavy tier: the real semgrep, native or Docker, must parse both files; fails closed if semgrep is unavailable).

- **The live scan refuses to scan a down target (plugin v0.13.9).** 2026-10-08 (a consuming project): the VM was parked outside its schedule, Cloudflare answered with its own error pages
  (530 tunnel down, 522 origin timeout) and ZAP reported HSTS-missing findings about those pages instead of saying the target was down. `livescan.mjs` now probes every target
  before Docker/ZAP starts (new `targetcheck.mjs`): connection failures, Cloudflare 52x/530 and Cloudflare-rendered 502-504 error pages, and a Cloudflare Access-only wall on a target with
  no auth headers are classified as not scannable. Any such target aborts the run with a blocking `target-down:<id>` finding ("scan not meaningful", exit 1), recorded as a failed live
  scan with `outcome: "target-down"` (the deploy debt stays, with its own reason) - never a pass, never header findings. Optional `schedule { days, from, to, tz }` on
  `predeploy.liveScan` or per target adds a note ("outside its declared schedule - probably parked on purpose" / "unexpected outage"); config-validated, informational only. Tests:
  `predeploy/targetcheck.test.mjs` (fixture 530/522/502 pages, Access redirect, healthy and origin-502 responses, real local server probe, schedule, config, record + debt).

- **Landings stop reporting KEPT for an empty leftover (plugin v0.13.8, D069 follow-up).** Windows cannot delete a directory that
  is a process's cwd - the shell that started `maple-land` from inside the worktree. The fail-closed removal then reported KEPT even
  though every file and the git registration were gone (8 empty `.worktrees/*` dirs piled up on 2026-10-07). An empty leftover now
  counts as removed with a warning, and `maple-reap` gains a pass that `rmdir`s empty leftover dirs (refuses non-empty or in-use
  dirs, so it can never delete data or follow a link).

- **Landings no longer keep their worktrees (plugin v0.13.6, D069 follow-up).** `maple-lib.sh` looked for its link tools via
  `dirname "${BASH_SOURCE[0]}"`, which is relative when a script is started as `bash plugin/scripts/agent-wt/x.sh`; after `maple-land`
  cds to the main root for cleanup, the tools looked missing and the fail-closed removal (correctly) kept every landed worktree and
  `_land`. The lib dir is now captured as an absolute path at source time (existence still checked per call). Regression test
  `agent-wt/lib-dir-abs.test.mjs`.

- **Worktree removal fails closed; the plugin cache never deletes a version in use (plugin v0.13.5, D069).** Incident 2026-10-07 (a consuming project): a plugin auto-update made
  `sync-plugin-cache` delete 0.13.0 while a 0.13.0 `maple-reap` was mid-run; the lib's captured `strip-reparse-points.ps1` path vanished, the error was swallowed and the junction
  strip silently did nothing (D012 - only the agent's own check saved the main `node_modules`). Now `maple_remove_worktree` resolves `strip-links.mjs` / `verify-no-links.mjs`
  (lstat-only node, never follows a link; replaces the PowerShell script) at call time (own dir, `CLAUDE_PLUGIN_ROOT`, the repo's `plugin/`, newest cache version), strips, then
  re-scans with the separate verify script; a missing tool, node, a failed strip or any remaining link prints an error, returns non-zero and deletes nothing (the `rm` fallback re-scans too).
  `maple-reap` (counts it kept, keeps the branch), `maple-land` (keeps worktree and branch), the land-queue integration worktree (dies loudly) and `heavy-run` (reports) treat it as kept.
  `sync-plugin-cache` now reclaims superseded versions on every run, only after a 24h grace (`MAPLE_SYNC_GRACE_HOURS`) and never while a live pid is in the version's `.in_use/`
  (written by `maple-lib.sh` at source time; dead pids are cleaned). Tests: `junction-safety` (missing tool, no-op strip, normal path) and `sync-cache-inuse`.
- **Secret scrubber regression fixed; `run-gate.mjs` Git Bash path fixed (plugin v0.13.4, D070).** D065 removed a consuming project's project copy of `scrub-secrets`, which caught more than the
  plugin's. The plugin hook now ports every missing pattern: Supabase `sb_secret_` keys (`sb_publishable_` is public and left alone), AWS temporary `ASIA` ids (word-bounded),
  labeled AWS secret access keys and session tokens (`aws_secret_access_key`, `AWS_SECRET_ACCESS_KEY`, `SecretAccessKey`, `aws_session_token`, `SessionToken`; any case), labeled Cloudflare API
  tokens and global keys (`CLOUDFLARE_API_TOKEN`, `CF_API_TOKEN`, `CLOUDFLARE_API_KEY`, `X-Auth-Key`). Labeled values are context-bound so 40-char git SHAs are not redacted. `docs/` reads are
  now scrubbed too (the skip is gone). `scripts/run-gate.mjs` had `"C:\Program Files\Git\bin\bash.exe"` in a normal JS string (backslashes eaten, `\b` a backspace), so its fallback never
  matched; it now imports the plugin's `find-bash.mjs` (this repo's `./plugin`, `$MAPLE_PLUGIN_DIR`, `$CLAUDE_PLUGIN_ROOT`, else the newest installed plugin copy). Tests:
  `plugin/scripts/hooks/scrub-secrets.test.mjs` (positive + near-miss per pattern, docs, matcher covers PowerShell), `plugin/scripts/gate/run-gate.test.mjs`.

- **The heavy tier runs against an isolated throwaway Supabase stack, never a dev stack (plugin v0.13.7, D071).** The heavy tier used the owner's own dev stack: in one consuming project it held
  migrations of unlanded branches (types-freshness red) and `db reset` would wipe the owner's local data; another consuming project hit the same risk. New `ci.stack { portBase, projectId?, exclude? }`
  in `maple.config.json` (schema, `validate-config.mjs`, plugin schema JSON) and `plugin/scripts/gate/ci-stack.mjs up | env | status | down` (+ `ci-stack-config|docker|env|lock.mjs`),
  generalised from a consuming project's `ci-supabase.mjs`: a copy of `supabase/` under `<git-common-dir>/maple/ci-stack/<id>/` with `project_id` `<dev id>-ci` and every port in
  `portBase..portBase+9` (role-stable slots), `--workdir`-bound CLI calls with an argv guard, Docker objects removed only after their project label is verified to equal the CI id,
  refusals when the id equals the dev id or any port is shared, a pid lock that never robs a live owner (dead owner: reclaimed + orphans swept), fresh volume per run, `down` from the
  EXIT trap, `env` printed for `eval` only (secret-bearing). `scripts/ci-local.sh heavy` uses it when `ci.stack` is set (template block 56420-56429) and otherwise warns loudly that it
  uses the dev stack; `scripts/check-types-fresh.mjs` honours `CI_SUPABASE_WORKDIR`; the `docker-unavailable` skip verification checks the CI block; `dockerWorks` waits up to 90 s (a
  loaded Docker Desktop needs 10-60 s for `docker info`). Unit set `ci-stack.test.mjs`, integration `ci-stack.integration.test.mjs` (really starts and stops the stack and diffs the dev
  stack's containers/volumes). Docs: [[quality]] heavy tier, [[docker]] (owner-run `netsh` for the block), plugin README step 5b.

- **The pre-deploy gate prunes its run workspaces and refuses to fill the disk (plugin v0.13.2, D068).** Incident 2026-10-07 (a consuming project): `<git-common-dir>/maple/predeploy/runs`
  grew to 298.5 GB because every gate run left its clean-room copy and scanner artefacts under `runs/<id>` and every live scan `runs/live-<ms>`, never pruned; C: hit 0 bytes
  free, Docker froze, a gate and a `supabase db reset` hung and worktree creation failed. Now (`plugin/scripts/predeploy/runs.mjs`): a run's scan copy and artefacts over 2 MB are deleted in
  a `finally` (kept: `run.json` + small reports; live scans keep the ZAP log tail in `live-scans/`); every gate/live start prunes first (dead-owner dirs, then `predeploy.runs`
  `{keep: 5, maxGB: 10}`, oldest first, stricter wins) and never touches a dir whose pid lock is alive; a start is refused when the repo drive has less than `predeploy.minFreeGB` (default 20)
  free, with the free space, `runs/` size and the prune command in the message; `run.mjs prune [--all]` and `doctor` (now also runs/ size and count, tf-plugin-cache size, free space).
  Deletion never follows junctions/symlinks (D012, tested with a junction into a sentinel dir). The deploy guard lets an agent run `run.mjs prune|doctor`; `rm -rf runs` and every other write under
  `maple/predeploy` stay denied. stamps, reports, `deploys.jsonl`, `live-scans/`, `emergency.*` and `tf-plugin-cache` are never pruned; the new keys are outside the config hash, so no stamp is invalidated.

- **Supabase MCP listings are answered with refs (plugin v0.13.1, D067).** The Supabase connector token lists only its default
  organization, while `get_project` and the other tools reach projects in the owner's other organizations by ref - sessions kept concluding
  "the connection only has one project". `mcp-guard` now answers `list_projects` / `list_organizations` (Supabase-shaped calls only; a
  team-scoped `list_projects` of another platform passes) with the repo's refs (`supabase.prodProjectRefs`/`devProjectRefs`,
  `supabase/.temp/project-ref`) and tells the session to call tools by ref.

- **Gate v2: light landings, batched heavy runs, production unchanged (plugin v0.13.0, D066).** Evidence (2026-10-05/06): one green fast tier took 6 attempts over
  hours - all environment failures, zero code failures (global pnpm mismatch; PowerShell's `bash` was WSL; `ci-local.ps1` and `.sh` disagreed; the Claude Code
  sandbox denies `/usr/bin/sleep`; 75-153 s gate-slot queues), "fast" ran minutes-long integration suites whenever `plugin/` changed, `maple-land` held one lock
  across rebase->gate->push and **stole it from a live holder after 900 s** while consumer gates take 11-95 min, and `SKIP_LIVE_GATE` recorded nothing.
  What changed: **(1) stages** - pre-commit is staged-file lint (`--max-warnings=0 --no-warn-ignored`) + the migration-name check, no `tsc`; `gate` (pre-push and
  landing) is the affected-only fast tier with no Docker, no live tier and no plugin integration suites; new **`heavy`** tier = fast (complete) + plugin integration
  suites + types-freshness + live RLS + all desktop E2E + Deno typecheck + Jev audit (moved out of `maple-land`, amending D059) + dep-freshness since the last heavy
  pass; `core`/`full` are folded into it and removed. Plugin suites split by file name (`*.integration.test.*` = heavy only; shared runner
  `plugin/scripts/gate/run-suite.mjs`). The summary table now shows per-step seconds and the wall time. **(2) heavy runs** - `plugin/scripts/gate/heavy-run.mjs`
  fetches the target tip, runs `ci.tiers.heavy` in a detached `.worktrees/_heavy-<sha8>` worktree (removed via `maple_remove_worktree`, D012), writes
  `<git-common-dir>/maple/heavy-pass/<sha>.json` on green (or a report under `heavy-runs/` on failure); Docker stays on demand (D052: started if needed, restart
  policies stripped, stopped again if the run started it). The Task Scheduler registration is in `docs/quality.md` (owner-run). **(3) promotion** - `predeploy`
  verify additionally requires a green heavy stamp for the exact HEAD and zero unpaid gate debt, on top of everything D060 required. **(4) gate debt** -
  `MAPLE_GATE_SKIP=<reason>` replaces `SKIP_LIVE_GATE` and accepts only `docker-unavailable` (verified: `docker info` fails or a stack port is unbindable) and
  `registry-unreachable`; each honoured skip appends `{sha, branch, step, reason, at, who}` to `<git-common-dir>/maple/gate-debt.jsonl`, an unlisted reason
  fails, and a green heavy run on a sha containing the commits pays the debt (a run with any skip writes no stamp). **(5) landing queue** - `maple-land` enqueues;
  the first lander becomes the queue owner, rebases every queued branch FIFO in a throwaway `.worktrees/_land` worktree (a conflicting branch is returned), runs ONE
  gate on the combined tip, fast-forward-pushes, and on a red gate bisects to the breaking branch (returned) and lands the rest. **A lock is never taken from a live
  pid** (stale only when its holder is dead; the corrupted-meta safety stays; `worktrees.lock.ttlSeconds` is now ignored; the per-checkout gate lock follows
  the same rule). **(6) one runner** - `scripts/ci-local.sh` is canonical; `ci-local.ps1` is a shim that finds Git Bash (never WSL) and execs it; `pnpm ci:*` go
  through `scripts/run-gate.mjs` for the same reason. **(7) sandbox-safe waits** - `pp_sleep` / `maple_sleep` fall back to `read -t` over a private FIFO when
  `/usr/bin/sleep` is denied. **(8) E2E** - Playwright serves the gate's own `next start` build on port 3100 (`E2E_PORT`, `reuseExistingServer: false`, build once
  per heavy run via `E2E_SKIP_BUILD=1`); port 3000 is never touched. **(9) template ports** - `supabase/config.toml` moves every port to the 5632x block (Windows
  reserves 54207-54906 here); `docs/docker.md` has the owner-run `netsh` administered-exclusion command. **(10) faster fast tier** - vitest `node` + `jsdom`
  projects; `knip.jsonc`, `.dependency-cruiser.cjs` and `.gitleaks.toml` escalate only their own step instead of the whole gate. **(11) docs-sync at landing** -
  `plugin/scripts/docs/check-docs-touched.mjs` (frontmatter `code:` ownership) prints a non-blocking warning in the gate summary, replacing the Stop-hook reminder.
  **(12) dogfood** - a root `maple.config.json` (ci.tiers fast/gate/heavy, single-branch `main`) so `/wt-land` works in this repo. Tests: `pnpm test:plugin-gate`
  (skip validation, debt record/pay/verify, promotion, heavy stamps, docs-touched, bash finder, ps1 shim), `lock-safety.test.mjs`, `land-queue.integration.test.mjs`
  (FIFO + one gate, conflict return, bisect, live lock never stolen, dead lander dropped, `--no-push`), `heavy-run.integration.test.mjs`, plus the predeploy e2e
  promotion cases. The D065 deploy guard protects the new state too: hand-written heavy stamps, gate-debt edits, forged gate pass
  stamps and direct `gate-cli stamp|pay` calls are denied, so a promotion stamp exists only if a heavy run produced it. Consumers: see "Consumer migration (D066)" in `plugin/README.md`.
- **Hooks v2 (plugin v0.12.0, D065).** Hooks live only in the plugin and cost one process per call. Removed: the three Stop reminders
  (dirty-tree-guard, docs-sync-reminder, decision-reminder), parallel-session-warn (the husky pre-commit warning stays), ask-gate (supersedes the D054 hook and
  its nested `claude -p` judge) and the template's project copies and registrations (eslint-fix, size-warning, build-counter: measured 14-22 s per .ts edit and
  a 40 s `tsc` every fifth, invisible to the model; lint, size and types run at commit and in the gate tiers). The seven duplicated plugin hooks in
  `.claude/settings.json` are gone (only the SessionStart branch echo remains). `plugin/hooks/guard.mjs` is now the single PreToolUse hook (matcher
  `Bash|PowerShell|Read|Grep|Glob|Write|Edit|MultiEdit` plus the mutating Supabase MCP tool names): it lazy-loads the guard modules a tool needs from `plugin/hooks/guards/` and runs them in
  one process, first deny wins, no child process on the no-op path (loop-budget-guard checks an fs sentinel before any git call). One quote- and heredoc-aware
  shell tokenizer (`guards/shell.mjs`) serves Bash and PowerShell, so a commit message that mentions a flag is data. New: `hook-bypass` (no `--no-verify`/`-n`,
  `core.hooksPath`, `HUSKY=0`, `--no-gpg-sign`, `commit.gpgsign=false`); credential reads from any shell verb plus `.dev.vars`, private `.pem`, example/sample/template
  files exempt; deploy guard baseline (wrangler deploy/pages deploy, supabase db push/functions deploy, terraform apply, vercel --prod) that config can only
  add to (an explicitly empty `predeploy.deployGuard.patterns` is now a config error), `git push` to `repo.prodBranch` needs the stamp, `$(...)`/backticks are
  no longer exempt, fail-closed on its own deadline; `mcp-guard` (mutating Supabase MCP tools only on a `supabase.devProjectRefs` project; new
  `supabase.devProjectRefs`/`prodProjectRefs` config); `worktree-guard` (`git worktree add` only under `<main-root>/.worktrees/` or `.claude/worktrees/`, never
  nested; `pi-run.mjs` now builds its worktree under the main root); cwd-guard normalises `/c/...`, `C:/...`, `C:\...`. scrub-secrets also covers PowerShell.
  `plugin/scripts/hooks/check-hook-wiring.mjs` (fast tier) fails a project that registers or keeps a copy of a plugin/removed hook; `/adopt-standard` no longer
  plants hook copies. Tests: `pnpm test:plugin-hooks` (fixture-driven guard contracts, dispatcher process test, wiring check, config).
- **New dependencies enter at the latest release (plugin v0.11.0, D064).** Agents add dependencies at versions remembered from training, so they land a
  major behind. Three mechanisms, none trusting discipline: the `dep-version-guard` PreToolUse hook (`Write|Edit|MultiEdit`) denies any added or re-specced
  dependency in a `package.json` (use `pnpm add`; removals, scripts/config edits and workspace/file/link/git/tag specs pass; no network); `bash-guard` denies
  `pnpm|npm|yarn|bun add pkg@<version>` behind the latest major (0.x: minor) after a registry lookup (4 s, fail-open with a warning; timeout raised to 10 s);
  `plugin/scripts/deps/check-dep-freshness.mjs` is a diff-scoped `ci:fast` gate (every dependency added/changed vs the merge-base with the target branch,
  `npm:` aliases resolved, an unreachable registry fails). Exceptions are `maple.config.json` `deps.exceptions[]`, each citing a `D###` that must exist in the
  decisions ledger (schema + validator updated). This repo moves to pnpm 12.9.1 with `minimumReleaseAge: 1440` in `pnpm-workspace.yaml` (the gate and hooks honor
  it when choosing "latest"); `/adopt-standard` step 6b plants the same setting and the gate wiring in consumers. AGENTS.md: read the installed version's
  docs/types, not memory. Tests: `pnpm test:plugin-deps` (parsing, diffing, floors incl. 0.x/ranges/aliases/prereleases, release-age selection, exceptions,
  a real temp-repo gate run, hook processes).
- **Live scan never sends auth headers to third parties (plugin v0.10.9).** The `replacer.full_list(n)` auth-header rules had no URL scope, so ZAP
  added every target's headers (e.g. the Cloudflare Access `CF-Access-Client-Id`/`-Secret` service token) to EVERY proxied request, including the
  third-party fonts, CDNs, Turnstile and analytics the scanned pages load. Each rule now sets `.url` to an anchored regex of its own target's exact
  scheme + host (+ port); foreign hosts, sibling subdomains, other ports/schemes, `host.evil`/`host@evil` lookalikes never match. Verified against
  ZAP stable in Docker; regression test generates a multi-target plan and asserts no rule matches a foreign origin. Rotate any service token
  configured in `liveScan.targets[].headers` that was used by a live scan on <= 0.10.8.
- **Reap never destroys uncommitted work (plugin v0.10.8).** `maple-reap` removed any `agent/*` worktree whose branch was an ancestor of the target, with
  `git worktree remove --force` falling back to `rm -rf`. A fresh worktree (`-b agent/x origin/<target>`, zero commits) is trivially "merged", so its
  in-progress uncommitted edits were deleted. Reap now keeps, merged or `--force`d: any worktree with `git status --porcelain` output; a branch at the
  target tip whose HEAD reflog moved within `staleHours` (fresh, not landed; a fast-forward-landed one goes on a later run); and `git worktree lock`ed
  worktrees. Regression test `reap-fresh-worktree.test.mjs`.
- **Live scan actually authenticates (plugin v0.10.7).** `buildPlan` put auth headers in a ZAP `replacer` job as `replacementString: "${ZAPSCAN_Hn}"`;
  ZAP does not expand env vars there and sent the literal text, so every target with `headers` was scanned unauthenticated (Access 403 pages produced
  false findings). The plan now has no replacer job; each header becomes ZAP `-config replacer.full_list(n).*` options in an `sh -c` script whose
  `"$ZAPSCAN_Hn"` the container's shell expands from `docker run -e`, so values stay out of host argv, the plan and disk. Before ZAP starts, the script
  curls each authenticated target with its headers and aborts on 401/403, a Cloudflare Access redirect or no response; a spider 401/403 on the target
  URL is also caught. Both record a blocking `auth-rejected:<target>` finding and print a loud error. Verified against a local echo server; regression tests added.
- **Prepush scripts are shellcheck-clean without suppressions (plugin v0.10.6).** The predeploy gate runs `shellcheck --norc -x --severity=style` and audits for
  `# shellcheck disable`; the prepush toolkit (lib, three tests, land-lock.sh) and `scripts/ci-local.sh` had 100+ findings and 4 disables in a consuming project's copy. Real
  if/then/else instead of `A && B || C`, `$'...'` snippets, argument arrays instead of unquoted splitting, exported cross-file variables, root-relative
  `shellcheck source=` directives. The template's own `ci-local.sh` (`run_live`) and `.husky/pre-commit` lose their last two disables too.
- **Nested gates inherit the parent's slot; tests are hermetic inside a hook (plugin v0.10.5).** A gate holding a machine-wide slot that ran a child gate
  (the ci-local self-test sandbox) made the child queue for a second slot: with the rest held by other sessions nothing progressed (a gate sat 30+ min).
  `pp_heavy_begin` now exports `PP_SLOT_INHERITED` and nested callers return at once. Also: `ci-local.sh` scrubs `git rev-parse --local-env-vars` once for
  the whole gate, and the prepush self-tests unset them, set `GIT_ALLOW_PROTOCOL=file` and abort (`must_be_temp`) unless every repo they create is inside their temp dir:
  run from a pre-push hook, git's exported `GIT_DIR` had let the tests re-initialise the real repo, set `core.bare=true`/a test user and add stray branches.
  The hook stub also finds the worktree root without `rev-parse` (a `core.bare=true` main checkout) and scrubs those variables before running the hook.
- **semgrep preset takes `options.timeout` (plugin v0.10.4).** The gate ran semgrep with its default 5 s per-rule timeout, and a timed-out rule
  is reported as a scanner error that the gate counts as a finding. Very large files (a consuming project `softphone.test.ts`, 3,300 lines) time out
  reproducibly. `options.timeout` (whole seconds) is now passed as `--timeout`; unset keeps the default. No rule or file is skipped.
  `semgrepArgs` extracted and unit-tested.

- **Predeploy remote leg takes no workflow input (plugin v0.10.3).** checkov CKV_GHA_7 flags `workflow_dispatch` inputs that affect the build.
  The gate now pushes the lightweight tag `predeploy/<sha>` (`predeploy.remote.tagPrefix`) and the workflow runs on `push: tags: predeploy/**`,
  building `github.sha`; runs are found by `--event push` + headSha. A stale tag is deleted and re-pushed to re-trigger. `remote.inputName` is removed.
  Template updated; ordinary pushes still never run it (manual-only, D102 preserved).

- **Image-debt finding keys are stable across runs (plugin v0.10.1).** The scan target of an OS/package finding is the image tarball's path in the run
- **Image-debt finding keys are stable across runs (plugin v0.10.2).** The scan target of an OS/package finding is the image tarball's path in the run
  directory, which differs every run, so every finding looked NEW against a snapshot from another run. The tarball path is normalised to `<image>` in the key
  (`stableTarget`); existing snapshots are migrated by the same function (no rescan). Test added.
- **Concurrency-proof landing (plugin v0.10.1).** The pre-push hook now `git fetch`es the target branch and refuses AT ONCE ("<branch> moved to
  <sha> (<subject>, by <author>) - rebase onto it and push again") when the pushed commit lacks the remote tip, then takes a per-branch LANDING
  LOCK under `<git-common-dir>/landing-locks` (shared by every worktree/session; owner = the `git push` process, so it lives until the push ends and
  a dead pid frees it; the holder record names session via `CLAUDE_SESSION_NAME`, branch, worktree, pid, sha), re-checks staleness on acquiring and
  again after the gate. A second pusher waits, printing "waiting for landing lock on <branch>: held by <holder> since <time> (pushing <sha>)"
  (`MAPLE_LAND_WAIT` caps it). `/wt-land` takes the same lock through `plugin/scripts/prepush/land-lock.sh` and re-enters it for its own push, so a raw
  `git push` can no longer bypass the semaphore. `landing-lock.test.sh` (in `test:plugin-prepush`) covers staleness, wait/timeout, stale-pid reclaim,
  re-entry, release on failure and two real concurrent pushes. `docs/quality.md` updated.
- **Git hooks fail closed in every worktree (plugin v0.10.1).** husky 9 sets `core.hooksPath` to the RELATIVE `.husky/_`, a directory it generates
  (gitignored) on `npm ci`; the setting is shared by all worktrees, but a worktree that never ran `npm ci` has no such directory and git then
  silently runs NO hook, so pushes from it skipped the pre-push gate (several went out ungated, one in 2.7 s). New
  `plugin/scripts/prepush/install-hooks.mjs` (+ `scripts/install-hooks.mjs`, run by `prepare` after husky) points `core.hooksPath` at one
  ABSOLUTE `<git-common-dir>/maple-hooks` per clone, shared by the main checkout and every worktree: thin stubs that run the worktree's own
  committed `.husky/<hook>` and REFUSE when it is missing; `HUSKY=0` is not honoured. `--check` verifies it; the `gate` tier calls it first;
  `/wt-start` installs it, and `/wt-land` repairs-then-verifies it before pushing. `install-hooks.test.sh` (in `test:plugin-prepush`) proves it
  with real `git push`es from real worktrees. Because `npm ci`/husky reset the path to the relative one (seen within an hour of the first
  install), the same stubs are also written into every worktree's `.husky/_` and the committed hooks re-run the installer to heal it.
  Adopters vendor the installer as `scripts/install-hooks.mjs` and add it to `prepare`.
- **Affected-only pre-push gate + shared toolkit (plugin v0.10.0).** `scripts/ci-local.sh gate` (what `.husky/pre-push` runs) now selects
  checks from the push range (the hook's own refs, else `@{upstream}`, else `origin/<default>`): changed-file eslint (`--cache`, per-checkout
  cache), `tsc --incremental` only for `.ts/.tsx/.mts` changes, `vitest related`, knip/depcruise only when the import graph may have changed
  (file added/deleted or an import/export line edited), build only for `src/`/`public/` changes, each plugin suite when its dir (or a shared
  plugin file) changed, docs-drift only for `docs/`/checker/deleted paths. Every step prints "ran" or "skipped (reason)" plus a closing table.
  Fails closed to the full fast tier: `--full` / `CI_FULL=1`, no resolvable range, or a change to the gate scripts, lockfile or shared config
  (`PP_FULL_RE`); the live RLS/@smoke tier keeps its own app-path rule. A tree that already passed `gate` (same git TREE sha, clean tracked tree,
  stamp under `.git/ci-gate-pass/`) is not re-run, so `/wt-land` + its push run it once. Heavy steps take one of N machine-wide slots
  (`MAPLE_GATE_SLOTS`, default 2; waiting gates print "waiting for gate slot (k ahead)"; a dead PID frees its slot). New
  `plugin/scripts/prepush/prepush-lib.sh` (+ `test:plugin-prepush`, 40+ checks incl. fail-closed, stamp, slot semaphore) is the reusable part:
  adopters vendor it into their own `ci-local.sh`. `ci:fast|core|full` are unchanged in coverage. The pre-push selection decisions use bash
  builtins only (no `$(...)`/grep/sed): on Windows under load a fork costs seconds and a gate makes ~40 decisions.
  Documented in `docs/quality.md` ("Affected-only pre-push") and the plugin README.
- **gitleaks path allowlists fixed (plugin v0.9.3).** The tree scan used an absolute `--source`, so gitleaks reported absolute file paths and every
  path-anchored allowlist (`^dir/file$`) in a repo's `.gitleaks.toml` silently never matched (the gate flagged fixtures the repo's own scan accepts). It now
  runs from inside the scan copy with `--source .`. `gitleaks.test.mjs` is the regression.

- **Per-entry expiry for decision-backed exceptions (plugin v0.9.2).** Optional `expires` (ISO date, within `reviewed` + `decisionsMaxAgeDays`)
  on an entry in `predeploy-decisions.json`: past it the entry stops excepting its finding and fails the gate as `decision-expired`; the report
  row shows it. For exceptions with a known removal trigger; the allowlist stays reserved. Unit + e2e tests.

- **store-secret.ps1 writes long secrets without leaking them (plugin v0.9.1).** It now calls Win32 `CredWriteW` directly (up to
  2560 bytes) instead of `New-StoredCredential`, which refused values over 512 bytes and printed a truncated copy of the secret in
  its error record. Every failure path prints a fixed message; verification compares stored length only.
- **Snyk preset (plugin v0.9.0).** `preset: "snyk"` makes Snyk Open Source a real blocking gate scanner: `snyk test --all-projects --dev`
  over the clean tree, every severity, `.snyk` ignores removed from the scan copy. The token is read just-in-time from the credential
  store (`options.tokenCredential`) into the snyk child's env only; a missing token/CLI, auth failure or no projects is a finding, never
  a skip. `snyk.test.mjs` uses a fake CLI.

- **Third-party image debt (plugin v0.8.0, D063).** Opt-in `predeploy.imageDebt` (`ownImages`, `file`, `maxDays`): a committed
  `predeploy-image-debt.json` listing each third-party image (exact pin, owner, plan, `due`, snapshot of finding keys). Its
  findings are reported in their own `THIRD-PARTY IMAGE DEBT: N findings across M images, due D` NOT-ZERO block, never counted as
  zero, never in the blocking count. The gate fails on growth (a finding outside the snapshot), a changed digest, findings left after
  `due`, an unlisted third-party pin, our own image listed, an invalid/stale entry, or an uncommitted file; shrink passes and is
  reported as progress. Snapshots grow only via `run.mjs --rebaseline-image-debt` (reviewable diff, due never extended, refuses on a
  failed scan). The stamp binds the file hash; the guard hook asks before editing it; `trivy-image` findings now carry `image`.
  `trivy-image` waits and retries (12 x 15s) when trivy's cache is locked by another process instead of failing the image.
  `--rebaseline-image-debt` scans third-party images only and names the scan failure per image.
  New `imagedebt.test.mjs` (24 tests: growth, due date, shrink, own image, coverage, ref change, rebaseline, stamp binding).

- **Image scan timeout + visible scan failures (plugin v0.7.2).** Trivy's own default timeout is 5 minutes: a large image (CUDA/torch emotion-server) or a loaded machine hit it and the report was silently missing (surfaced only as `no-report`). Scans now get `--timeout` = the image's `timeoutSec` (default 2h) and a missing report is an `image-scan-failed` finding with trivy's last stderr lines.

- **Image build timeout (plugin v0.7.1).** A heavy image (the CUDA/torch emotion-server) exceeded the fixed 30-minute build timeout and surfaced as an empty `image-build-failed`; builds now default to 2 hours, per image `timeoutSec`, and say when they timed out.

- **Third-party image scanning + rule-wide decision entries (plugin v0.7.0, D062).** `trivy-image` accepts
  `{ name, ref }` to pull and scan an image exactly as deployed (the VM runs many third-party images the gate
  never saw). Decision-backed entries may be rule-wide: `scope: "*"` + `maxSeverity` + an exact rule id, for
  advisory noise that belongs to the rule; a worse finding still blocks and the report counts what the entry
  covers. New `trivy-ref.test.mjs` (Docker + network) pulls an EOL alpine and asserts it is scanned.

- **Decision-backed exceptions + checkov fixes (plugin v0.6.0, D061).** A second, permanent exception file
  `predeploy-decisions.json` (`predeploy.decisions`) beside the expiring allowlist: scanner + rule + exact
  `file[#resource]` scope (no wildcards) + a `D###` that must exist in `docs.decisions` + why-it-cannot-be-fixed +
  `reviewed` date. No expiry; the gate fails on a missing decision, a stale scope, an invalid/wildcard entry, an
  uncommitted file, or a review older than `decisionsMaxAgeDays` (default 180, max 365). The report shows them as a
  separate NOT ZERO count with the "essentials only" rule (`decisionExceptions`, `totals.decisionBacked`); stamps bind
  the file's hash and the guard hook asks before editing it. Findings now carry the scanner's `resource` (checkov,
  trivy, osv). Suppressions are flagged unless backed by an entry: `suppression-audit` now also catches
  `eslint-disable`, `.eslintignore`, gitleaks allowlist blocks and knip `ignore*` config, and skips the two exception
  files. **checkov**: the zero-byte `--config-file` rejection is fixed (a `{}` config is written) and is now proven by a new Docker test (`checkov.test.mjs`: checkov runs and fails on a planted public bucket). The test also exposed that a repo `.checkov.yaml` was still auto-loaded next to `--config-file` and could skip rules, so the scan copy now drops checkov/semgrep/trivy/hadolint/shellcheck ignore files. Docs:
  `docs/predeploy-gate.md`.

- **Enforced pre-deploy gate (plugin v0.5.0, D060).** New `predeploy` block in `maple.config.json`
  (schema + validator): a list of checks (`command` local, `preset` built-in scanner, or `github:` remote-only
  with a written reason), zero findings of any severity by default, exceptions only through a committed,
  expiring allowlist (reason, owner, expiry; expired/unused/uncommitted fail). `/predeploy-gate` runs every
  check on the exact commit, writes a stamp bound to sha + config hash + allowlist hash; a `predeploy-guard`
  PreToolUse hook (Bash/PowerShell/Write/Edit) blocks configured deploy commands without a valid stamp and
  blocks tampering with the stamp state; `verify.mjs` lets deploy scripts check the same stamp. Remote leg is one
  `workflow_dispatch` workflow for the candidate sha (template shipped). `doctor` lists missing tools with
  install commands and Docker fallbacks. The aggressive live ZAP scan (full active policy, only guards: no
  real customer credentials, no PSTN calls) is a post-deploy verification whose debt blocks the next deploy.
  Owner-only TTY emergency override, default off. Docs: `docs/predeploy-gate.md`.

- **Quality gate finds `typescript` from the audited repo (plugin v0.4.1).** The installed plugin cache has no node_modules, so the bare `import "typescript"` failed and the gate silently ran as a no-op in every mission. The compiler is now resolved at run time from the audited repo, then the plugin checkout, with a plain error if neither has it.

- **Jev per-function code-quality GATE (plugin v0.4.0, D051).** Ported
  MapleLens's `tools/jev/audit.mjs` per-function audit (extraction via the
  TypeScript compiler API, typed Jev questions, exact/near-duplicate
  detection, severity scoring) into the plugin as the canonical copy —
  `plugin/scripts/jev/audit/{extract,fingerprint,questions,report,config,
  state-dir,gate,run}.mjs`, using this plugin's own Jev client (Pi-first
  routing, DPAPI credential cache), config from the target repo's
  `maple.config.json` `quality.jevAudit` block (new schema key, opt-in —
  `enabled` defaults to false), and cache/report under
  `<repo>/.maplelens/audit/<slug>/` only when that path is gitignored,
  else a per-user plugin-owned state dir. New `--gate` mode audits only
  changed/edited functions and fails when any trips a BLOCKING rule: an
  exact duplicate (deterministic, fails CLOSED), a Jev-confirmed
  near-duplicate (p >= 0.9), a Serious+ security score at confidence >=
  0.6, a can-fail function with no visible error handling (excluding a
  documented best-effort catch), or a Wasteful+ efficiency score —
  everything else is a non-blocking warning. Every Jev-dependent rule
  fails OPEN (prints "quality gate: Jev unavailable, only deterministic
  checks ran" and never blocks on it) while the deterministic duplicate
  rule always still applies; a sensitive/denylisted function is never sent
  to Jev and never blocks. An inline `// jev-audit: accept <rule> —
  <reason>` comment suppresses one rule for one function, visible in code
  review — there is no flag to skip the gate itself. Wired into
  `maple-land.sh` as a landing step after the repo's own CI gate is green
  and before the push, skipped when `quality.jevAudit.enabled` isn't true;
  a new `/quality-gate` command runs it by hand (`--full`/`--report`).
  `docs/decisions.md`/doc-page text is proposed, not applied — see the
  session's task report.

- **jev-model-routing inverted to Pi-first, plus a credential cache (plugin
  v0.3.1, D058).** Owner decision: the default executor is now the
  cheapest — Pi on `gpt-5.6-luna` — whenever Pi is available; Jev only
  escalates (small->luna, medium->terra, big/high-risk/production/security
  ->sonnet/opus) at confidence >= 0.8, and fail-open never lands on opus.
  New `plugin/scripts/jev/ladder.mjs` (`PI_MODEL_LADDER`, `startModelFor()`,
  `nextRung()` for escalating after a failed validation).
  `route.mjs`'s `chooseExecutor()` now returns `{model, kind}` instead of
  `{executor}`. `pi-run.mjs` takes a `model` param, defaults to
  `gpt-5.6-luna`, and gained a `--model`/`--task`/`--prompt` CLI. Also:
  `client.mjs` now caches the OS-credential-store read in a short-TTL
  (`jev.credentialCacheTtlSeconds`, default 300s), DPAPI-encrypted
  per-user file — never the plaintext key on disk — cutting the
  Get-StoredCredential PowerShell round trip roughly in half on a cache
  hit. See `plugin/README.md`'s Jev section.

- **Jev decision-model integration (plugin v0.3.0).** Three new skills —
  `jev-model-routing` (pick `haiku`/`sonnet`/`opus`/`pi` before delegating
  to a sub-agent), `jev-skill-select` (rank the installed skill catalog,
  may say none apply), `jev-search` (post-search sufficiency + next-query
  decisions) — plus a `SubagentStop` hook
  (`plugin/hooks/jev-validate-subagent.mjs`) that judges a sub-agent's
  final report against its task before the main session trusts it, blocking
  once (guarded by `stop_hook_active`, never twice) when Jev is confident
  the work isn't done. Shared client/config/redact/log/validate modules
  under `plugin/scripts/jev/`; a trimmed headless-Pi runner
  (`pi-run.mjs`, ported from MapleLens's `tools/jev/worker-pi.mjs` +
  `worktree.mjs`) backs the `pi` executor. Fail-open everywhere — no
  credential, timeout, or malformed reply falls back to the non-Jev
  default, never an error. New `jev.*` `maple.config.json` key (schema +
  `validate-config.mjs`). See `plugin/README.md`'s "Jev" section, D057.

- **`maple-reap` no longer deletes worktrees it doesn't own.** Reported from
  MapleLens: a session kept a worktree of `main` itself at `.worktrees/main`
  as its merge base; reap treated "under worktrees.root" as ownership, found
  `main` "merged into origin/main" (trivially true), and deleted both the
  worktree and the local `main` branch, taking a running app's build output
  with it. That assumption held while the root was a sibling dir only our
  scripts wrote to; D055 moved it inside the repo, where anyone parks
  worktrees. Pass 1 now reaps only branches matching the naming pattern and
  never `target` / `prodBranch` / `devBranch` (pass 2 guards the same
  branches for prefix-less patterns). The same pass also removed every
  DETACHED worktree unconditionally — dirty trees, and commits reachable from
  no branch — and now removes one only when clean and merged.
  `reap-ownership.test.mjs` rebuilds the incident; against the old script it
  fails 7 of 12, reproducing all four losses.

- **knip survives Windows Application Control.** knip's `oxc-resolver`
  ships an unsigned native module that Windows Application Control refused
  to load ("An Application Control policy has blocked this file"), turning
  the fast tier red and blocking every push on an environment fault rather
  than a finding. `pnpm run knip` now goes through `scripts/run-knip.mjs`,
  which runs the same knip in a `node:24-bookworm` container only when that
  exact error is detected; any other failure and every real finding still
  fail, and a missing Docker fails loud. Its node_modules and pnpm store live
  in a per-repo named volume so the host install is untouched.
  `KNIP_FORCE_CONTAINER=1` exercises the fallback. (The block itself turned
  out to be path-scoped: the same binary loads from the relocated repo.)

- **The standard now reaches the projects that use it (D053).** The
  maple-standard ships as a `directory`-source plugin marketplace, but
  Claude Code does not read that directory live — it COPIES it into
  `~/.claude/plugins/cache/<name>/<version>/`. That cache had been frozen
  at v0.1.0 since 2026-07-27 while the repo moved on to v0.2.0, so every
  adopting project was silently running July's plugin: no `skills/`, and
  none of the six session commands. It went unnoticed because the stale
  `~/.claude/commands` + `~/.claude/skills` duplicates that D051 had
  already superseded were shadowing the plugin's copies. New
  `plugin/scripts/sync-plugin-cache.mjs` content-hashes `plugin/` against
  the cache and re-mirrors on drift (temp-dir + atomic swap, preserves
  `.in_use`, prunes only this plugin's older versions), driven by a
  `~/.claude/settings.json` SessionStart hook — that layer is chosen
  deliberately, since the plugin's own `hooks/hooks.json` ships inside the
  very cache that goes stale and cannot bootstrap itself. `--check` and
  `--force` for manual use; fails open so it can never block a session. The
  shadowing globals were moved to `~/.claude/backups/`, not deleted.

- **Parallel-session worktrees moved inside the repo (D055).**
  `worktrees.root` now defaults to `<repo>/.worktrees` instead of a sibling
  `../<repo>-wt` directory, so a project is one filesystem path and nothing
  lives outside the checkout. The explicit `worktrees.root` override is
  unchanged. `maple_ensure_loop_state_gitignored` was generalized into
  `maple_ensure_gitignored <entry>` (keeping every hard-won edge case: CRLF
  tolerance, the missing-trailing-newline guard that once un-ignored a real
  `.env.local`, and `git commit --only`), and `wt-start` / `wt-preview` /
  `dev-burner` each call it with `.worktrees/` so an adopting repo
  self-heals without `/adopt-standard`. `tsconfig.json`, `eslint.config.mjs`
  and `.dependency-cruiser.cjs` exclude it; vitest, knip, playwright and the
  docs scripts were checked and need no change, their globs already being
  anchored below the repo root.

- **`git clean` double-force is now blocked (bash-guard guard 3).** Moving
  worktrees inside the repo put them within reach of `git clean` for the
  first time. Sandbox-verified: `git clean -xfd` prints `Skipping repository
  .worktrees/<slug>` and is safe, but `-xffd` prints `Removing .worktrees/`
  and takes every worktree with it — including the `node_modules` / `.next`
  junctions pointing at the MAIN checkout's real directories, which a
  recursive delete follows. That is precisely the D012 mechanism that gutted
  a main tree three times in three days. The guard counts force flags across
  short clusters and `--force` (stopping at `--` so a pathspec is not
  miscounted) and blocks at two; single `-f` is untouched.
  `hooks.bashGuard.cleanGuardEnabled=false` opts out.

- **Asking style is inline-first, and enforced (D054).** A modal option menu
  stops the turn and makes the owner arbitrate, so `AskUserQuestion` is now
  the exception rather than the default: ask plainly inline and keep working
  on everything the answer does not block; make the obvious calls instead of
  asking. When a decision genuinely branches, the options must be contrasted
  and exactly one marked `(Recommended)`. `ask-gate.mjs` gained a pure,
  IO-free Tier 0.5 that nudges once per question set when that mark is
  missing — it runs before any doc retrieval and has its own budget, so it
  can never wall off a question that is actually needed.
  `ASK_GATE_MODALITY_DISABLE=1` turns just that tier off.

- **Local Docker stacks are on-demand, never auto-start (D052).** The
  machine had 4 Supabase CLI stacks / 44 containers, all auto-starting on
  every Windows boot, because `supabase start` stamps `restart:
  unless-stopped` on every container it creates — Docker Desktop resurrects
  the whole stack at login regardless of whether the project is being
  worked on. 36 containers ran continuously; 3 (on dead stacks) were stuck
  in permanent restart loops. Two of the four stacks — `project-local`
  (12 containers) and `supabase` (12 containers, owned only by the legacy
  legacy project folder) — matched no `config.toml` on disk for
  any live project: 24 of 44 containers, 64% of the load, were orphans.
  Removing them plus `docker image/volume/builder prune -a` reclaimed
  91.4GB (78.48GB images, 2.97GB volumes — dead parallel-session worktree
  DBs like `<project>-s4`/`s5`/`s6`, `<project>-verify1`/`2`/`3` — 9.93GB
  build cache), landing at 20 containers / 20 images / 5 volumes / 13.58GB.
  The key fix is `docker update --restart=no` on every remaining container:
  while `unless-stopped` is set, a container's `StartedAt` resets on every
  boot, so idle time is unmeasurable; setting `restart=no` both stops the
  auto-start and turns `StartedAt`/`FinishedAt` into a truthful last-used
  timestamp, since a container only starts from then on when someone starts
  it. New standard: no container carries a restart policy other than `no`;
  `dstack up` re-strips the policy `supabase start` re-adds every time;
  stack last-used = `max(StartedAt, FinishedAt)`, idle >14 days flags a
  stack for archiving via the weekly `/docker-audit`, which reports and
  asks — never removes on its own; an orphan (no matching `config.toml`)
  can be archived immediately regardless of age. See [[docker]].

- **IDs are repo-global across worktrees (D050).** `next-task-id.mjs`
  allocated from `max(#T in THIS worktree's tasks.md) + 1` and serialised on
  `docs/tasks.md.lock` — both per-worktree, so two parallel `agent/<slug>`
  sessions each scanned their own branch-local `tasks.md`, each saw `#T41` as
  the highest, and each handed out `#T42`; neither lock could see the other,
  and the collision surfaced only at `/wt-land` with both branches already
  written. The number now comes from `max(counter, live scan) + 1`, where the
  counter is `<git-common-dir>/maple/id-counters.json` (`git rev-parse
  --git-common-dir` resolves to the main checkout's `.git` from inside any
  linked worktree, so all worktrees share one file — inside `.git`, so never
  committed and never conflicting) and the scan walks every worktree from
  `git worktree list --porcelain`, resolving each through its own
  `maple.config.json`. The scan is not redundant: the counter doesn't exist on
  first run, a fresh clone starts empty, and a branch can carry ids allocated
  before this shipped. The `--add` mutex moved to
  `<git-common-dir>/maple/id-alloc-<kind>.lock`, so it serialises across
  worktrees. Read-only queries (bare, `--decision`, `--session`) now report
  the same repo-global number `--add` would allocate — a preview that
  disagreed with the allocator is exactly what a hand-guessing agent copies.
  `--check` stays local-only on purpose: two worktrees both holding `#T7` is
  normal (shared history), so a cross-worktree duplicate scan would be nearly
  all false positives. New `--root <path>` names the worktree explicitly —
  `CLAUDE_PROJECT_DIR` is set once at session start and does not follow a `cd`
  into a worktree, the same trap `resolve-root.mjs` documents. Everything
  fails open: no git, no `git` on PATH, or an unwritable `.git` degrades to
  the old single-worktree behaviour rather than refusing to allocate. New
  `plugin/scripts/docs/lib/id-store.mjs`; escape hatches `MAPLE_ID_STORE_DIR`
  and `MAPLE_ID_SHARED=0`. Verified against a two-worktree scratch repo: 6
  concurrent allocations across both worktrees produced 6 distinct ids,
  `#T`/`D`/`S` all interleave correctly, and both fallback paths still
  allocate.

- **Skills and session commands ship in the plugin (D051).** The plugin had
  no `skills/` directory at all. `credential-manager` lived only in
  `~/.claude/skills/` and `/todo`, `/project-status`, `/session-end`,
  `/represent`, `/review-aspect` only in `~/.claude/commands/` — machine-local,
  unversioned, and invisible both to a second machine and to any project
  adopting the standard. All six now ship in `plugin/skills/` and
  `plugin/commands/`. `credential-manager` was genericized on the way in
  (`<Project>-<Service>-<Purpose>` placeholders instead of one project's real
  target names; the BOM-pipe incident kept as an unattributed cautionary note)
  and is the counterpart to the `deny-credential-paths.mjs` hook — that hook
  blocks reading `.env*`, and blocking without offering a working alternative
  just pushes an agent toward asking the owner to paste the secret into the
  transcript. The three allocator-aware ported commands now call the
  plugin-bundled allocator with `--root` instead of assuming a project-local
  `scripts/next-task-id.mjs`. Plugin bumped to 0.2.0.

- **Worktree teardown no longer deletes through build-output junctions
  (D012).** Root-caused in a consuming project (2026-07-30) after three
  gutted-node_modules incidents in three days: Next.js/Turbopack writes
  junctions under a worktree's `.next/node_modules/`
  (`require-in-the-middle-<hash>` / `import-in-the-middle-<hash>` — the
  Sentry require-hook externals) whose targets are the MAIN checkout's real
  `.pnpm` package dirs, and `git worktree remove --force` —
  `maple_remove_worktree`'s first step — follows junctions during its
  recursive delete: it empties the TARGET and leaves the dir
  (sandbox-verified; current MSYS `rm -rf` and `cmd rmdir /s` unlink
  junctions safely). `maple_remove_worktree` now strips every reparse point
  inside the worktree first (new `strip-reparse-points.ps1` — a walk that
  deliberately does NOT descend through links, since Windows PowerShell
  5.1's `-Recurse` follows junctions and would reach the main tree), and
  `_maple_link_dir` rmdir's an existing link instead of `rm -rf`-ing it
  (the maple-preview re-link path). Regression test:
  `plugin/scripts/agent-wt/junction-safety.test.mjs` (junction on Windows,
  symlink on POSIX; asserts the link target's files survive teardown),
  wired as `test:plugin-agent-wt` into fast 6/7 next to the loop-pack
  tests — verified failing against the pre-fix lib (target gutted to 0
  entries) and passing after.

- `/adopt-standard` shakedown fixes from its first real adoption
  (a consuming project, 10 defects): the "what this command
  writes" summary no longer contradicts step 6's hook-wiring body; step 2
  now documents a non-interactive (`AskUserQuestion`-unavailable) fallback
  that infers/defaults conservatively and records every assumption
  prominently instead of guessing silently; step 1's prod/dev checkout
  heuristic now resolves ROLE from directory-name convention and
  repo-wide branch existence, not from either checkout's current (often
  mid-work, non-stable) HEAD; step 2's checklist now covers
  `worktrees.root`/`worktrees.namePattern` explicitly, including their
  linked-worktree-aware default resolution; `repo.standingLoopBranch`'s
  ask no longer conflates the branch name with whether the loop pack is
  active (`loops.enabled` controls that); `$CLAUDE_PLUGIN_ROOT` resolution
  for an agent invoking the scripts directly (outside a plugin-loaded
  session) is now documented; step 7 now distinguishes a red gate caused
  by this command's own scaffolding from a red gate surfacing genuine
  pre-existing docs debt (report the latter, never silently fix it); and a
  new "Adopting a project with existing docs" section captures the
  real-world lessons.
- `docs/standard-architecture.md`'s canonical `maple.config.json` example
  (models a consuming project) corrected to match its real layout —
  `prodBranch: "production"` (was the stale `"main"`; that project has no
  `main` branch) and `lint.roots` reflecting the real `app/src`/`admin/src`/
  `frontend/app` roots (was a generic `src`/`frontend/src` that doesn't
  exist in that project) — plus its step-6 wording aligned with the
  adopt-standard fix above (no per-project hook merge; collision-flagging
  only).
- Fixed `plugin/scripts/docs/lib/preamble.mjs`'s legacy blockquote-preamble
  parser hardcoding bold markdown (`**Audience:**`) as the only recognized
  label form — a real adopting project's identical-structure, non-bold
  preamble (`> Audience: ...`) was silently unrecognized, producing false
  "no anchor" drift-gate warnings. Both forms parse identically now, and a
  legacy page with only `Audience:`/`Authoritative for:` (no `Code:`/
  `Enforced by:`/etc.) correctly counts as anchored, matching the
  frontmatter path's own parity. New standalone tests in
  `plugin/scripts/docs/lib/preamble.test.mjs`.
- Bundled the canonical docs tooling into the plugin (`plugin/scripts/docs/`
  — `check-docs-drift.mjs`, `generate-docs-index.mjs`, `next-task-id.mjs`,
  `doc-search/search.mjs`), config-driven via `maple.config.json` `docs.*`
  so non-template adopters get them without owning copies (#T13). This
  template's own `scripts/*.mjs` are now thin delegates to the bundled
  versions — `package.json` scripts, husky hooks, and CI tiers are
  unaffected.
- Docs system aligned with Google OKF v0.1 (D010): pages carry YAML
  frontmatter (`type`/`title`/`description`/`tags`/`timestamp` +
  `audience`/`authoritative_for`/`code`/`reference_for`); the legacy prose
  blockquote preamble still works but the drift gate now warns on it.
  `docs/index.md`'s Catalog section is generated from each page's
  frontmatter `description` between `<!-- catalog:begin/end -->` markers;
  the gate errors if it goes stale. Both `[[wikilinks]]` and relative
  markdown links to in-docs `.md` files are now validated (external
  http(s) links ignored). All 10 of this template's own `docs/*.md` pages
  migrated to frontmatter as the reference implementation.
- Instantiated from the maple-standard template.
