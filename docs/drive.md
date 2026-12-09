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

`node plugin/scripts/drive/drive.mjs <feature> [--root <dir>] [--url <base>] [--cdp <endpoint>] [--snapshot] [--screenshot <path>] [--out <dir>] [--headed] [--list]`

- **Never starts a server.** It checks the app answers first and fails with "not reachable" otherwise.
- Base URL: `--url`, else `maple.config.json` `drive.url`, else `http://localhost:3000`.
- Playwright is loaded from the app's own project (`playwright`, `playwright-core` or `@playwright/test`); missing gives an install message. `--cdp` attaches to Electron or an open Chromium instead of launching one.
- Config (`drive` block, all optional): `url`, `storageState` (default login state file), `timeoutMs` (default 10000).
- Auth: test accounts only. An entry's `auth:` (or `drive.storageState`) is a Playwright storage-state file, kept gitignored and produced by the app's e2e setup from its seed. `${ENV_NAME}` in a `fill` value expands from the environment; an unset variable fails the step. No `.env*` reading.

## Result (stdout JSON; exit 0 pass, 1 fail, 2 usage)

`{ feature, url, ok, steps:[{step, ok, error?}], checks:[{check, ok, error?}], proof:{screenshot, snapshot}, title, durationMs, review?, snapshot?, error? }`. Proof defaults to `<root>/.maple/drive/<feature>/proof.png` and `snapshot.yml` (ARIA snapshot); it is saved on failure too. `--snapshot` also inlines the snapshot, `review` carries the entry's `check:` lines for the human.

## Feature map (`docs/feature-map.md`)

One `## <feature>` heading each; bullets `route:`, `auth:`, `check:`, and nested lists `steps:` (`goto|click|fill|press|hover|wait`; `fill: selector => value`; `wait: <ms>` or a selector) and `expect:` (`visible|text|url`; these decide pass/fail). Template: `plugin/templates/feature-map.md`. An unknown feature fails with the instruction to add its entry: that is how the map grows. `--list` prints known features.

## Tests

`pnpm test:plugin-drive` (parser, helpers, failure paths); the integration set drives real Chromium against a local server (heavy tier).
