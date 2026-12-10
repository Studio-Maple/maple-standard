---
type: guide
title: drive (per-app verification driver)
description: one tested CLI that opens a named feature in the running app, saves an accessibility snapshot and proof.png, and prints a JSON result the board attaches; features come from docs/feature-map.md, which grows as features are touched.
tags: [verification, playwright, board, skills]
timestamp: 2026-12-09
audience: agents verifying UI changes, and anyone adding a feature to an app's map
authoritative_for: [the drive CLI, the feature-map format, the drive config keys and result JSON]
code: [plugin/scripts/drive/drive.mjs, plugin/scripts/drive/lib.mjs, plugin/skills/drive/SKILL.md, plugin/templates/feature-map.md, plugin/scripts/drive/drive.test.mjs, plugin/scripts/drive/drive.integration.test.mjs]
---
# drive

D099 priority 2 (#T20): one shared driver replaces ad-hoc browser automation. Agents verify UI with it and attach its proof to the ticket or mission.

## CLI

`node plugin/scripts/drive/drive.mjs <feature> [--root <dir>] [--url <base>] [--cdp <endpoint>] [--ref <#T..|release>] [--env dev|prod] [--app <name>] [--out <dir>] [--viewport mobile|tablet|desktop|WxH] [--snapshot] [--screenshot <copy-path>] [--headed] [--list]`

- **Never starts a server.** It checks the app answers first and fails with "not reachable" otherwise.
- Base URL: `--url`, else `maple.config.json` `drive.url`, else `http://localhost:3000`.
- Playwright is loaded from the app's own project (`playwright`, `playwright-core` or `@playwright/test`); missing gives an install message. `--cdp` attaches to Electron or an open Chromium instead of launching one.
- `--ref` is the task (`#T20`) or release id the proof belongs to (default `adhoc`); `--env` and `--app` default from `drive.env` / `drive.app` in `maple.config.json` (else `dev` and `project.slug`).
- `--viewport` sets the page size: `mobile` (375x812), `tablet` (768x1024), `desktop` (1280x720, the browser default) or `WxH` (integers, 200-4096 each, e.g. `390x844`). Size only: no touch or mobile user agent. Without the flag nothing changes and `viewport` is `null` in the proof; with it, `proof.json` records `viewport: {name, width, height}`. A bad value exits 2.
- Config (`drive` block, all optional): `url`, `app`, `env`, `storageState` (default login state file), `timeoutMs` (default 10000).
- Auth: test accounts only. An entry's `auth:` (or `drive.storageState`) is a Playwright storage-state file, kept gitignored and produced by the app's e2e setup from its seed. `${ENV_NAME}` in a `fill` value expands from the environment; an unset variable fails the step. No `.env*` reading.

## Proof (board contract)

Written to `.maple/proof/<app>/<ref>/<capturedAt>/` of the **main checkout** (the parent of `git rev-parse --git-common-dir`), so a worktree's proof survives the worktree being reaped; `sha` stays the worktree's own HEAD, and artifact paths are relative to the main checkout. `--out <dir>` replaces `.maple/proof` as the base (relative to `--root`; paths outside the main checkout are absolute; no gitignore edit). (`#` dropped from the ref, timestamp filesystem-safe; all paths in the JSON are repo-relative). `drive` adds `.maple/proof/` to the main checkout's top-level `.gitignore` only when `git check-ignore` says it is not already ignored; it never writes a `.gitignore` in a sub-folder or worktree, and outside git it writes proof under `--root` with no `.gitignore`. The proof location is the main checkout's top level even when run from a worktree, a sub-folder of one, or a submodule or separate-git-dir checkout. Files: `proof.json`, `proof.png`, `snapshot.yml` (ARIA), `steps.log`. Stdout prints the same JSON; exit 0 pass, 1 fail, 2 usage. Proof is saved on failure too.

`proof.json`: `{ app, ref, feature, sha, env, url, capturedAt, driver: "drive@<version>", verdict: "pass"|"fail", summary, steps:[{label, ok, note?}], artifacts:[{kind: png|snapshot|log, path, sha256, bytes}], viewport: {name, width, height}|null, title, durationMs, proof, error? }`. `sha` is the git HEAD of `--root`; the board treats proof as stale once HEAD moves. `summary` is one line a board reader understands: the entry's `check:` prose on pass, the failing step on fail. `--snapshot` also inlines the snapshot on stdout.

**Masking** (nothing secret or personal in the proof): filled values never appear in the JSON, snapshot or log (step label shows the selector only, note says "value hidden"); the screenshot masks `password`/`email`/`tel` inputs, every field a `fill` step touched and the entry's `mask:` selectors; the snapshot has the text/value of those elements blanked and emails, phone numbers and token-like strings scrubbed (also from URL, title, errors).

## Feature map (`docs/feature-map.md`)

One `## <feature>` heading each; bullets `route:`, `auth:`, `check:`, and nested lists `mask:` (selectors to hide in proof), `steps:` (`goto|click|fill|press|hover|wait`; `fill: selector => value`; `wait: <ms>` or a selector) and `expect:` (`visible|text|url`; these decide pass/fail). Template: `plugin/templates/feature-map.md`. An unknown feature fails with the instruction to add its entry: that is how the map grows. `--list` prints known features.

## Tests

`pnpm test:plugin-drive` (parser, helpers, failure paths); the integration set drives real Chromium against a local server (heavy tier).
