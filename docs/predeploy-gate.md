---
type: guide
title: Pre-deploy gate
description: the enforced zero-findings gate in front of every deploy: checks, allowlist, stamp, guard hook, live ZAP policy, emergency override.
tags: [quality, gates, security, deploy]
timestamp: 2026-10-07
audience: anyone about to deploy, configuring the gate for a project, or blocked by the deploy guard
authoritative_for: [the pre-deploy gate's rules, stamp model, live-scan policy, allowlist format and enforcement]
code: [plugin/scripts/predeploy/, plugin/hooks/guards/deploy-guard.mjs, plugin/commands/predeploy-gate.md, plugin/templates/predeploy-remote.yml]
---
# Pre-deploy gate

D060. The pre-push gate keeps the inner loop fast and Docker-free; it is not
a release signal. The **pre-deploy gate** is: **zero findings from every
scanner we can run, warnings included**, on the exact commit about to ship,
enforced by a hook instead of by discipline. CI minutes are spent only on the
one thing that must run on GitHub.

## Config (`maple.config.json` → `predeploy`)

| Key | Meaning |
|---|---|
| `checks[]` | each `{ id, command \| preset \| github }`. `command` runs locally (non-zero exit = finding, or a `parse` kind). `preset` is a built-in scanner (see below). `github: <workflow>` is remote-only and must carry a written `why`. |
| `allowlist` | committed, **expiring** exceptions file, default `predeploy-allowlist.json` |
| `decisions`, `decisionsMaxAgeDays` | committed **permanent** decision-backed exceptions file, default `predeploy-decisions.json`; max review age 1..365 days, default 180 (D061) |
| `imageDebt` | opt-in dated third-party image debt ledger: `{ ownImages: [...], file?, maxDays? }` (below, D063) |
| `minSeverity` | per gate / per check floor, default `info` (everything counts) |
| `stampTtlHours`, `allowlistMaxDays` | defaults 72 / 90 |
| `remote` | `{ workflow, ref?, timeoutMin, pollSec }` for the single dispatch workflow |
| `deployGuard.patterns[]` | `{ id, regex }` ADDITIONAL deploy commands the guard blocks; the built-in baseline (wrangler deploy/pages deploy, supabase db push/functions deploy, terraform apply, vercel --prod) and `git push` to `repo.prodBranch` always apply; an explicitly empty list is an error (D065) |
| `emergency` | `{ enabled: false, maxMinutes: 60 }` owner-only override |
| `liveScan` | the aggressive post-deploy ZAP scan (below) |
| `runs` | `{ keep: 5, maxGB: 10 }` retention of the disposable run workspaces (D068, below) |
| `concurrency` | checks run at once, default 4 (real parallelism: tool calls never block the event loop) |
| `fastLane` | opt-in deploy-first lane (D076, see Fast lane below), off unless `enabled: true` |
| `minFreeGB` | free GB the repo drive must have before a gate or live scan starts, default 20 (D068) |

Validation (`validate-config.mjs`) rejects any check command that hides its
own failure (`|| true`, `--exit-zero`, `--no-exit-code`, `--max-warnings=N`,
raised audit/severity floors) and a disabled guard. There are no silent
thresholds: exceptions live in exactly two files, the expiring allowlist and the decision-backed list below.

## Presets

`gitleaks` (tree + full history), `semgrep` (`--disable-nosem`), `osv-scanner`
(every tracked lockfile, dev deps), `npm-audit`, `trivy-fs`, `trivy-image`,
`shellcheck` (style), `actionlint`, `hadolint`, `checkov`, `tflint`,
`terraform` (init/validate/fmt), `deps-freshness`, `supabase-advisors`,
`gh-alerts`, `snyk`, `suppression-audit`. File scanners run on a clean `git archive`
export of the candidate SHA. A tool that is on PATH but does not run (broken
shim, Application Control) falls back to its Docker image; a missing tool is a
`tool-missing` finding, never a skip. `predeploy doctor` prints install
commands.

**Images** (`trivy-image`): `options.images` entries are either `{ name, context, ... }` (built
from the candidate tree) or `{ name, ref, platform? }` — a THIRD-PARTY image run as-is, pulled by the exact
ref that is deployed (tag or digest) and scanned for vulnerabilities and secrets. Every image that runs in
production must be listed, ours or not: an unscanned image is a hole, not a zero. `ref` and `context` are
mutually exclusive; an unpullable ref is an `image-pull-failed` finding. Pulled images are removed afterwards
only if they were not already present. Findings carry `name: target` as location and `pkg@version` as resource.
`options.concurrency` (integer 1..16, default 3) is how many images are prepared (pulled or built, then saved) at once. The trivy scans
themselves run one at a time behind a process-wide trivy lock, shared with any other check that needs trivy (e.g. `trivy-fs`, which holds it
for its whole run; the wait shows as `queuedMs`).

**Snyk** (`snyk`): `snyk test --all-projects --dev --severity-threshold=low` over the clean candidate tree. The account
token is read just-in-time from the credential store (`options.tokenCredential`, default `Snyk-Token`; Windows Credential
Manager via the CredentialManager module) and given to the snyk child as `SNYK_TOKEN` in its environment only: never set in
the gate process, never written to a file/report/argv, and `snyk auth` (plaintext config) is never used. A missing token or
CLI, an auth failure, "no supported projects" or an unparseable result is a finding, never a skip; `.snyk` policy files are
removed from the scan copy so ignores cannot hide a finding.

**Stale** (`deps-freshness`): any deprecated package in a lockfile (direct or
transitive); a direct dependency more than 1 major behind, or not on latest
and published more than 12 months ago. Both numbers are options.

**semgrep timeout** (`semgrep` preset): `options.timeout` (whole seconds, optional) passes semgrep's per-rule,
per-file `--timeout`. Unset keeps semgrep's default of 5 s. A rule that times out is a scanner error, and the gate counts scanner
errors as findings, so a very large file on a loaded machine can fail the gate on speed alone. A higher limit lets every rule
finish; it skips nothing and is configuration, not a suppression.

**Suppressions** (`nosemgrep`, `checkov:skip`, `eslint-disable`, `.trivyignore`,
`.semgrepignore`, `.snyk`, `osv-scanner.toml`, `gitleaks:allow`, a `.gitleaks.toml`
with an allowlist, a knip config with `ignore*` keys, ...) are findings in
themselves (`suppression-audit`). Policy (D061): **flagged, not mirrored.** A
suppression survives only if it is removed (preferred), or backed by a
decision-backed entry with `scanner: "suppression-audit"`, `rule:
"suppression-file:<name>"` / `"suppression:<marker>"` and the exact file as
`scope`. Where a tool has a flag the gate also disables it (semgrep
`--disable-nosem`, gitleaks `--ignore-gitleaks-allow`, trivy/osv empty ignore
files), and the scan copy never contains `.checkov.yaml`/`.checkov.baseline`,
`.semgrepignore`, `.trivyignore`, `trivy.yaml`, `.hadolint.yaml` or
`.shellcheckrc` (checkov, for one, loads `.checkov.yaml` even next to
`--config-file`). Two honest limits: the project's gitleaks config is still
honoured for its custom rules (only its allowlist blocks are flagged), and an
eslint flat-config `ignores:` array is not detected (config is code); `eslint-disable`
comments and `.eslintignore` are.

## Allowlist

```json
{ "version": 1, "entries": [
  { "check": "semgrep", "id": "rule.id", "location": "optional substring",
    "reason": "why", "owner": "who", "expires": "YYYY-MM-DD" } ] }
```

Expired entries fail the gate; expiry further than `allowlistMaxDays` is
invalid; entries matching nothing fail (`allowlist-unused`); the file must be
committed and unmodified. The guard hook asks the owner before any edit to it.

## Decision-backed exceptions (permanent, essentials only)

The allowlist stays empty by design. The few findings that can never be fixed
(a KMS key policy's root `kms:*` statement, data residency vs. replication, a
carrier allow-listed public IP, a scanner false positive) live in a second,
**permanent** file, `predeploy-decisions.json`. The rule is **essentials only**:
if it can be fixed, it is fixed; if it can merely be deferred, it goes in the
expiring allowlist.

```json
{ "version": 1, "entries": [
  { "scanner": "checkov", "rule": "CKV_AWS_109",
    "scope": "infra/aws/kms.tf#aws_kms_key.recordings",
    "decision": "D160", "why": "why it cannot be fixed (20-600 chars)",
    "reviewed": "2026-10-01" } ] }
```

- **scope** is one exact `file` or `file#resource` (resource = the scanner's own id:
  checkov/trivy `aws_kms_key.x`, osv `name@version`). The finding's `:line` is
  ignored so entries survive line drift. No wildcards, directories or `..`.
  A path-only scope covers that rule in that one file only, so prefer
  `file#resource`.
- **decision** must exist in the project's decisions ledger (`maple.config.json`
  `docs.decisions`), else `decision-missing`; an unreadable ledger fails closed.
- **No expiry, but a forcing function**: `reviewed` older than
  `decisionsMaxAgeDays` (180) fails as `decision-review-overdue`; re-review means
  confirming it is still unfixable, then bumping the date.
- **Optional `expires`** (`YYYY-MM-DD`, at most `reviewed` + `decisionsMaxAgeDays`) for an exception with a known
  removal trigger (e.g. a rollback host destroyed in a later phase). Past it the entry excepts nothing and is a blocking
  `decision-expired` finding (like an allowlist expiry); the report row shows `expires`. Put the trigger in `why`.
- `decision-stale` when the scope matches no finding of a check that ran;
  `decision-invalid` for bad shape, duplicates, wildcard scope, unknown scanner,
  future date; `decision-uncommitted` when the file is untracked or modified.
  The file is hash-bound into the stamp and the guard hook asks the owner
  before any edit.
- The report prints these as their **own** line, never folded into a zero:
  `*** N DECISION-BACKED EXCEPTIONS (...) — NOT ZERO ***`, the rule `ESSENTIALS
  ONLY`, and one row per entry (`decisionExceptions` in the JSON report, plus
  `totals.decisionBacked` and a per-check `decisionBacked`).
- **Rule-wide scope (the one sanctioned wildcard, D062)**: `"scope": "*"` with `"maxSeverity": "info"`
  covers every finding of that exact scanner+rule up to that severity, for advisory noise that belongs to the
  rule and not to any resource (a per-finding list would be dozens of entries). It needs the same D###, why and
  review date, goes stale when it matches nothing, a finding of the same rule above the ceiling still blocks, and
  the report lists it with its count (`* (rule-wide, up to info)`) — never hidden.
- Precedence: a finding is first matched against decision entries, then against
  the allowlist. The suppression-audit scan skips both exception files.

## Third-party image debt (dated, shrink-only; D063)

Third-party images we run but cannot patch ourselves (a jambonz stack, mysql, redis, ...) can carry thousands
of findings that do not reach zero by the next deploy. This is **not** an allowlist and nothing is hidden:
`predeploy.imageDebt` opts a project into a committed, dated ledger, `predeploy-image-debt.json`.

```json
"imageDebt": { "ownImages": ["call-plane", "srs"], "file": "predeploy-image-debt.json", "maxDays": 30 }
```

```json
{ "version": 1, "entries": [
  { "name": "mysql", "ref": "mysql:8.0@sha256:...", "owner": "<owner>",
    "plan": "patch-layer rebuilds / version bumps tracked in #T214",
    "due": "2026-10-11", "baselined": "2026-10-02",
    "findings": [ "CVE-2024-1234|libssl3@3.0.1|mysql:8.0 (debian 12)" ] } ] }
```

- **Coverage**: every `trivy-image` image that is not in `ownImages` must have an entry (even with an empty
  snapshot) else `image-debt-unlisted`; `ref` is the exact pin (`context:<dir>` for a tree build on a third-party
  base). An entry for an image no longer pinned is `image-debt-stale`.
- **Our own images** (`ownImages`) can never be listed (`image-debt-own-image`); they must be zero.
- **No growth**: a finding of a listed image that is not in its snapshot (a new CVE) stays a blocking finding and
  adds `image-debt-growth`; a changed pin/digest is `image-debt-ref-changed` until re-baselined.
- **Dated**: after `due` any remaining finding fails (`image-debt-overdue`). `due` must be at most `maxDays`
  (default 30) after `baselined`; re-baselining never moves it.
- **Shrink is allowed** and reported as progress (`N fixed since the snapshot`).
- The file must be committed and unmodified (`image-debt-uncommitted`); the stamp binds its hash and the guard hook
  asks the owner before any edit.
- **Reporting**: in-snapshot findings are never counted as zero and never mixed into the blocking count. The
  report prints `*** THIRD-PARTY IMAGE DEBT: N findings across M images, due YYYY-MM-DD - NOT ZERO ***` plus a row
  per image (owner, due, days left, plan); JSON: `imageDebt`, `totals.imageDebt`, per-check `imageDebt`.
- **Adding findings** to the accepted debt needs an explicit run whose output is committed:
  `node run.mjs --rebaseline-image-debt [--owner X --plan "..." --due YYYY-MM-DD]` re-scans every
  `trivy-image` check, refuses if any scan failed, rewrites the snapshots (existing owner/plan/due are kept; the
  flags are only for new entries; `due` must be within `maxDays`) and prints `+added/-removed` per image. It issues
  no stamp; review the diff and commit it.

## Run workspaces and disk hygiene (D068)

Incident 2026-10-07 (a consuming project): every gate run left its clean-room copy and scanner artefacts under
`<git-common-dir>/maple/predeploy/runs/<id>` and every live scan left `runs/live-<ms>`, forever; 298.5 GB later C: had 0 bytes
free, Docker froze and agents could not create worktrees. A run dir is now a **disposable workspace** (`plugin/scripts/predeploy/runs.mjs`):

- **Prune at run end** (a `finally`, so pass, fail and exception alike): the `tree/` scan copy, every link and every artefact larger than
  2 MB (image tars, ZAP reports) are deleted. Kept per run: `runs/<id>/run.json` (sha, exit code, times) and small scanner reports in
  `out/`, for debugging a failed run. A live scan keeps its container log's tail as `live-scans/<id>.zap.log` and its ZAP report as
  `live-scans/<ts>-zap-report.json` (as before).
- **Prune at start** of every gate / live scan (covers killed runs): dirs whose pid lock is dead are deleted; then the retention cap keeps the
  newest `predeploy.runs.keep` finished dirs (default 5) and at most `predeploy.runs.maxGB` GB (default 10) under `runs/`, oldest first, whichever is stricter.
- **Never a live run**: each run holds `runs/<id>/.run.lock` (pid + start time). A dir whose owner pid is alive (a concurrent gate in the same repo) is never
  deleted, not even by `prune --all`; a second gate on the same sha while the first runs gets a `<sha>-<pid>` dir instead of clobbering it. A lock older than 24 h
  counts as stale (pid reuse).
- **Free-space floor**: a gate or live scan refuses to start when the repo drive has less than `predeploy.minFreeGB` (default 20) free, checked **after** the start
  prune; the message names the free space, the `runs/` size and count, and the prune command.
- **Links are never followed** (D012): a run dir can hold `node_modules` junctions into the real checkout. Deletion uses `lstat`, unlinks every
  symlink/junction as a link and recurses only into real directories.
- **Never pruned**: `stamps/`, `reports/`, `deploys.jsonl`, `live-scans/`, `emergency.*` and `tf-plugin-cache/` (a reusable cache; `doctor` reports its size). `runs` and
  `minFreeGB` are not part of the config hash, so retuning them never invalidates a stamp.
- **Commands**: `run.mjs prune [--all]` (`--all` clears every finished dir) and `run.mjs doctor` / `doctor.mjs` (adds runs/ size and count, tf cache size, free space; a breach of the
  floor is a gap). The deploy guard lets an agent run exactly those two (`node <plugin>/scripts/predeploy/run.mjs prune|doctor` with `--all --json --dry-run --pull --root DIR`);
  `rm -rf` of `runs/` or any other write under `maple/predeploy` stays denied.

## Stamp and enforcement

`/predeploy-gate` (`plugin/scripts/predeploy/run.mjs`) runs every check on a
clean tree and writes `<git-common-dir>/maple/predeploy/stamps/<sha>.json`
bound to the sha, a hash of the `predeploy` config and a hash of the allowlist (also the decisions and image-debt files).
`verify.mjs` (exit 0/1) is the check deploy scripts call. The
`deploy-guard` (inside the PreToolUse dispatcher; Bash, PowerShell, Write, Edit) blocks any
command matching `deployGuard.patterns` unless the stamp verifies (sha, TTL,
config + allowlist hashes, clean tracked tree, no unscanned live deploy), and
blocks tool writes to the stamp directory itself. Editing an exception file (allowlist, decisions, image-debt ledger, `maple.config.json`) is an `ask` for the owner, from the Write/Edit tools and from a shell command that writes it (redirect, `tee`, `sed -i`, `cp`/`mv`/`rm` onto it, `Set-Content`, `node -e`, `git rm`, `git checkout <ref> -- file`, also inside `bash -c` / `pwsh -Command`); readers, `git diff|log|show|add|commit` and the gate itself stay silent. Stamps also bind a hash of the decision-backed file. An unparseable
`maple.config.json` fails closed. Projects also call `verify.mjs` from their
deploy script's preflight (belt and braces).

**Heavy promotion requirement (D066).** `verify.mjs` and the guard additionally require, on top of everything above, a green **heavy** run for the exact `HEAD`
(`<git-common-dir>/maple/heavy-pass/<sha>.json`, written by `pnpm ci:heavy` / the scheduled `plugin/scripts/gate/heavy-run.mjs`, or `gate-cli attest` from a verified OfficeCI job (D073): live RLS + E2E, plugin
integration suites, Jev audit, dep-freshness; see [[quality]]) and **zero unpaid gate debt** among the commits `HEAD` contains (`MAPLE_GATE_SKIP` skips are
recorded in `gate-debt.jsonl` and paid only by a green full heavy run on a containing commit). The refusal says which of the two is missing. There is no
config knob to turn it off; a project must configure `ci.tiers.heavy` before it can deploy.

**Attested passes (D073).** `node <plugin>/scripts/gate/gate-cli.mjs attest --kind predeploy --sha S --officeci-job J` imports a *standard* predeploy pass (`run.mjs`, never `--live`) that ran on OfficeCI: the same verification as the heavy kind ([[quality]]), then the stamp shape `run.mjs` writes, valid `stampTtlHours` from the job's finish time and bound to this checkout's config/allowlist/decisions hashes (so `S` must be a clean HEAD), with `who=officeci:J`, `via=attest`. The guard allows `attest` but still blocks hand-written stamps, `gate-cli stamp|pay`, and an `attest` that sets `OFFICECI_URL`/`OFFICECI_TOKEN` inline.

**Emergency override**: default off. `emergency.mjs --reason "..."` needs an
interactive terminal and the owner typing a phrase naming the sha; grants one
sha for `maxMinutes`, appended to `emergency.log.jsonl`, warned on every use.
There is no flag or env var. The guard also **denies any tool call that would run `emergency.mjs`** (direct `node`, through `bash -c` / `pwsh -Command`, `eval`, or an npm/pnpm script that runs it); reading it (`cat`, `grep`, `git log`) is allowed. Owner-only: run it yourself in a terminal. This is text matching on the command, a second fence next to the terminal check and typed phrase, not a replacement for them.

## Remote-only part

One input-less workflow (template `plugin/templates/predeploy-remote.yml`)
for what needs a clean-room runner, triggered only by the lightweight tag
`predeploy/<sha>` the gate pushes (no dispatch inputs: checkov CKV_GHA_7). The
gate triggers it for the candidate sha (whose branch must already be pushed), waits, reuses a prior green run for the
same sha, and the stamp requires `success` for that sha. Alert state that is
only readable from GitHub (code-scanning, Dependabot, secret-scanning) is read
locally with `gh api` (`gh-alerts`) instead of spending minutes. CodeQL needs
GitHub Advanced Security on private repos and its CLI licence forbids local use
there, so it is a `github` check only where GHAS exists; Semgrep covers SAST
locally.

## Live scan policy

An attacker will not be gentle, so neither is the scan. `predeploy.liveScan`
runs ZAP in Docker as a **full active scan with the full attack policy**
(every scanner, strength High, threshold Low, spider + AJAX spider, optional
OpenAPI import) against **every configured live HTTP(S) target**. Zero findings
of any severity unless allowlisted (check id `live-scan`). Exactly two guards,
both configured per project:

1. **No real customer credentials.** Auth is only ever `{ name, credentialRef }`
   headers resolved just-in-time from the OS credential store (scan/service
   tokens); inline secrets and customer-looking refs are rejected.
2. **No PSTN calls.** `callOriginationExcludes` (URL-path regexes) are excluded
   from every target's context; the list must be non-empty or
   `noCallOriginationRoutes: true` must say there are none.

**Stamp model: post-deploy verification that blocks the NEXT deploy.** A live
scan only means something after a deploy, so it cannot gate that deploy. Every
deploy the guard allows is a ledger entry; `predeploy-gate --live` records a
scan with the ledger position it covers; a new stamp (and the guard's
verification) requires a **clean scan covering the latest deploy**. Findings or
no scan = no next deploy. Several steps of the same stamped sha do not owe
debt against their own stamp. Deploy scripts mark failed deploys with
`record-deploy.mjs --outcome failed` so a failed deploy owes no scan. A
target that produced no traffic fails (`target-no-coverage`); an empty report
is not a clean report.

**Reachability preflight.** Before Docker/ZAP starts, every target is probed once (`targetcheck.mjs`). A target that is
down - connection failure, Cloudflare 52x/530 or Cloudflare-rendered 502-504 error page - or, if it has no auth headers, answers
only with a Cloudflare Access login, makes the run stop with a blocking `target-down:<id>` finding ("scan not meaningful"). The
record is a failed live scan with `outcome: "target-down"` (deploy debt stays); no ZAP findings are produced about an error page.
Optional `schedule: { days, from, to, tz }` (on `liveScan` or a target) only adds a note saying whether the target was expected
to be up (a parked VM outside its window is the usual cause). Re-run the live scan inside the window.

## Preflight and timing (D075)

`node plugin/scripts/predeploy/run.mjs preflight [--check ID ...] [--allow-dirty] [--pull] [--json]` runs only the gate's fast verdicts (seconds)
and exits 0/1. A normal `run.mjs` starts with the same preflight. If the run could stamp (full run, clean tree) and any verdict fails, it
stops: exit 1, a report with `stage: "preflight"`, no scanner started, no stamp. A run that cannot stamp (`--check` subset, `--allow-dirty`)
treats failures as advisory and continues. `preflight --live` is refused (use `blockers --live`, below).

It adds no rule: each failure is a verdict the full gate would reach later, from the same code (`gate-preflight.mjs`). It checks the tracked
tree, the exception files (allowlist, decisions + ledger, exposure coverage, image-debt pins, committed state), live-scan debt (full runs),
the remote leg (candidate pushed, a matching runner online or a green run reusable), tools, Docker reachability and credential presence
(name only). Check-scoped failures go through the gate's severity floor, decisions and allowlist first. It cannot judge what needs scanner
findings: `allowlist-unused`, `decision-stale`, `image-debt-growth`, `image-debt-overdue`; the full gate still does.

Timing: each check result carries `startedAt`, `endedAt`, `ms` (`endedAt - startedAt`: the check's own run time, not queue wait) and `queuedMs`
(batch start until a pool slot or the trivy lock picked it up). The run report has a `timing` block (`startedAt`, `endedAt`, `wallMs`,
`concurrency`, `checkMsSum`) and a `preflight` block.

## Blockers first (#T32)

The gate runs in two scan phases. **Phase 1, blockers:** the cheap blocking scanners, which read tracked files or git objects and start no build, image, dependency-database lookup or network scan: the `gitleaks` preset (tree plus the whole git history, all refs), `suppression-audit`, `actionlint`, `shellcheck`, `hadolint`. **Phase 2, main:** everything else (SAST, dependency audits, Trivy, image builds, Terraform/checkov, stack-exposure, remote, plain `command` checks), `predeploy.concurrency` at a time as before. These classes come from what each scanner does; the code records no durations. A project can move a check with `phase: "blockers" | "main"` on the check (a plain `command` check is `main` unless told otherwise; `trivy-image` and `github` checks cannot be blockers because their verdict needs the whole run). `phase` is not part of the stamp's config hash.

If a run that could stamp (full run, clean tree) has a blocking finding in phase 1, it stops there: the phase-1 findings go through the same severity floor, decision-backed exceptions and allowlist as the final verdict (an excepted finding never stops a run), then exit 1, the normal report with `stage: "blockers"`, `stoppedEarly: true` and `notRun`, no stamp, no long scanner started. Stale/unused exceptions and image debt are judged only on the final, merged result. A run that cannot stamp (`--check`, `--allow-dirty`) runs every selected check, blockers first. A clean run still runs every check and issues the same stamp (checks in config order); the only change is the order and that the report carries `phases` (and `timing.phases`). The output prints `phase 1/2 blockers: ...` before `phase 2/2 main: ...`. Trade-off: the phases run one after the other, so phase 2 starts when the slowest blocker ends.

`node plugin/scripts/predeploy/run.mjs blockers [--check ID ...] [--allow-dirty] [--pull] [--json] [--live]` runs the fast preflight, then ONLY phase 1, and exits 0/1. **It is not the gate:** it says so, issues no stamp, writes no `reports/<sha>.json`, is never recorded in the claimed-green ledger, and takes no machine gate lock (the blockers are light and read-only, and queuing behind another repo's long gate would defeat it; its run workspace has its own per-repo lock). **Run it before the heavy tier.** With `--live` it also runs the quick half of the live scan against the deployed targets (reachability, then the anonymous exposure probes, judged like the scan does); it starts no ZAP or Docker and writes no live-scan record, so it can never clear deploy debt.

Live scan (`--live`): the exposure probes and the exception-file verdicts already ran before ZAP; now a blocking one stops the run before ZAP starts and is recorded as a failed scan with `outcome: "blockers-first"` (deploy debt stays). The ZAP run itself (spider, passive rules, active scan) is one tool run and is NOT split.

Live blockers, in order (all before ZAP; all also in `blockers --live`): (1) reachability (`target-down:<id>`); (2) the anonymous exposure probes; (3) the **header check** (`headers-live.mjs`, #T33): one anonymous GET per HTTPS target (same policy as the reachability probe: no redirect following, 15 s timeout) and ZAP rule **10035, Strict-Transport-Security not set**, under ZAP's own conditions (HTTPS response, header absent; a 3xx with a relative or same-host-same-port https `Location` is exempt, assuming ZAP's default passive threshold); only a 2xx/3xx answer is judged (a 4xx/5xx may be a bot challenge to this client, so it is left to ZAP with a note). Plain-HTTP targets, targets with auth headers (an anonymous GET would see the Access wall) and targets whose URL the ZAP context excludes are skipped. The finding has ZAP's identity (check `live-scan`, id `zap-10035`, severity low, location = the normalised target URL). ZAP's own location is whichever crawled URL it listed first, so the locations are NOT guaranteed identical: the pre-check therefore defers to ZAP whenever an exception for that rule exists on the host (a live allowlist entry, or a valid decision entry including a rule-wide one, whose location/scope is on the target's host, or a bare host or path-only value that could apply to it). It then raises nothing, prints a note and leaves the verdict to the ZAP run; it only reads the exception files and never marks an entry used or unused. An expired entry, or one for another host or rule, does not defer. A context exclude pattern the pre-check cannot compile (Java-only syntax) also leaves that target to ZAP. A network error on that GET is the reachability outcome (`target-down`), never a header finding. Other header rules (anti-clickjacking, `X-Content-Type-Options`, CSP) are not pre-checked: their ZAP trigger conditions are not established, so they still surface only from the ZAP run. ZAP stays the authority: this check never clears debt, and on a clean pass ZAP still runs.

## Fast lane (D076)

Opt-in, off by default. Deploy first, enforce after: a change that provably touches only low-risk paths may deploy before its heavy +
predeploy run, which is then owed within a deadline. Amends D066/D060. Code: `fastlane.mjs`, `fastlane-rules.mjs`, `fastlane-cli.mjs`;
the guard and `verify.mjs` decide through `verifyDeploy`. Command: `plugin/commands/fast-lane.md`; see also [[quality]].

Config `predeploy.fastLane`: `enabled` (required boolean), `allow` (globs, required non-empty when enabled; a catch-all is rejected),
`deny` (globs, only adds to the built-in list), `deadlineHours` (1..48, default 12), `permitMinutes` (5..240, default 60; also the window for
a multi-step deploy under the permit), `gateTiers` (default `["gate"]`; a tree-bound pass stamp of one of these must exist). `targets` (see Targets below), `fastLane` is excluded
from the stamp config hash, so opting in invalidates no stamp.

**Eligibility** is a proof from the diff between the nearest fully stamped commit (green heavy + predeploy pass, searched 2000 commits back)
and HEAD. Every changed path must match no deny pattern and at least one `allow` pattern. Deny wins; a path matching neither is unclassified and
refused; renames judge both names; submodule pointer and symlink changes are refused. The built-in deny list covers migrations, infra/deploy,
auth/permissions/RLS, edge functions, dependency manifests and lockfiles, CI/gate/hook config, the gate's own exception files, secret/env files and
git plumbing. No stamped base, or HEAD already stamped, means no fast lane.

**Permit** (`fastlane-cli.mjs permit`) requires: tracked tree clean, HEAD on a remote branch, gate tier green on the tree, no unpaid gate debt,
eligible diff, no other open debt, and a clean gitleaks scan of base..HEAD (fails closed, no allowlist). It is bound to the sha and the rules hash and
expires after `permitMinutes`.

**Targets (D087).** `fastLane.targets` gives each deploy target its own mode: `{ "staging": "default", "production": "owner-only" }`. `default` = a routine permit suffices (the lane is the default route for that target); `owner-only` = the permit must record the owner's explicit approval for this run (`permit --target production --owner-approved "<owner's words>"`; ask the owner first, it is per run, sha-bound and spent by the deploy); `off` = no fast lane. A target not listed is `off`; `targets` absent = today's single lane (one debt blocks every deploy, `permit.json`, no `--target`). The deploy target comes from the deploy guard: an extra `deployGuard.patterns` entry may carry `target: "staging"`. It refines the built-in match of the same command (`wrangler deploy --env staging`); an unlabeled deploy, a built-in-only match, a push to `repo.prodBranch`, labels that disagree, or any production segment in a chained command is `production`. Each target has its own permit file (`permit.json` for production, `permit-<target>.json`), debt and rollback record. A staging debt never blocks a production deploy, and never vouches for one: production still needs the full heavy + predeploy stamp for its own exact HEAD, unless an owner-approved production permit exists. A staging debt still blocks further staging fast lanes until paid and shows in `status` (`debts[]`; `debt`/`action` are the most urgent; exit 10/11 if any is open). The allow/deny lists and the rules hash are shared by all targets, so migrations stay denied everywhere (a staging that shares the production DB is safe). Owner-only is procedural against agents, like the permit itself: nothing but the CLI writes the permit, and it records the approval text.

**Debt.** The first allowed deploy under a permit makes the guard record one debt: heavy + predeploy owed on that commit within `deadlineHours`. While it is
open, other production deploys are refused except (1) a fully stamped commit containing the indebted one (pays it) and (2) a rollback to the debt's
fully stamped base (closes it as rolled back). Stamps on the commit or any descendant pay it. Past the deadline nothing is rolled back
automatically: deploys stay blocked and both ways out are printed. State lives in `<git-common-dir>/maple/predeploy/fast-lane/` (`permit.json`,
`debt.jsonl`), guarded like other gate state.

```
node plugin/scripts/predeploy/fastlane-cli.mjs check|permit|status [--target T] [--owner-approved TEXT] [--root DIR] [--json]
```

`check` and `permit` exit 0 eligible / issued, 1 refused (reasons printed); `check` writes nothing and skips the secret scan. `status` exits 0 clear,
10 debt owed, 11 debt overdue; `--json` carries `action.run` / `action.on` for a scheduled runner.

## Commands

```
node plugin/scripts/predeploy/run.mjs [--check ID] [--list] [--json] [--pull]
node plugin/scripts/predeploy/run.mjs --live [--pull]     # after a deploy
node plugin/scripts/predeploy/livescan.mjs --dry-run      # write + print the ZAP plan, send nothing
node plugin/scripts/predeploy/verify.mjs                  # exit 0/1
node plugin/scripts/predeploy/doctor.mjs [--pull]         # missing tools / credentials by name, runs/ size, free space
node plugin/scripts/predeploy/run.mjs preflight [--check ID] [--json]   # fast verdicts only
node plugin/scripts/predeploy/run.mjs blockers [--live] [--json]         # preflight + cheap blocking scanners; not the gate, no stamp (#T32)
node plugin/scripts/predeploy/fastlane-cli.mjs check|permit|status   # fast lane (D076)
node plugin/scripts/predeploy/run.mjs prune [--all]       # delete disposable run workspaces (agents may run this)
node plugin/scripts/predeploy/record-deploy.mjs --outcome failed
```
