---
name: drive
description: Use after any UI change, and when a board task or mission needs verification proof, to open the feature in the running app with the shared drive CLI and attach its proof (JSON, proof.png, snapshot.yml) instead of ad-hoc browser automation.
---

# drive

One shared, tested driver per app. Do not hand-roll Playwright scripts, screenshot loops or browser-pane clicking to verify UI.

```sh
node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/drive/drive.mjs <feature> [--url <base>] [--snapshot] [--screenshot <path>]
node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/drive/drive.mjs --list
```

1. Run it from the app's repo root (or `--root <dir>`). It uses the dev server that is already running (`drive.url` in `maple.config.json`, else `http://localhost:3000`) and never starts one. App down: say so, do not start a second one.
2. Read the JSON: `ok`, `steps`, `checks`. Exit 1 means fail: fix the app (or the entry), rerun. Proof lands in `.maple/drive/<feature>/` (`proof.png`, `snapshot.yml`).
3. Attach the result JSON and the two proof paths to the ticket log / mission report. `review` lines are for the human: surface them, do not self-judge them.
4. Feature not in `docs/feature-map.md`: the CLI says so. Add a `## <feature>` entry (template: `plugin/templates/feature-map.md`) with route, steps and expect, then rerun. That is how the map grows; never write entries up front for features you did not touch.
5. Logins use test accounts only: a gitignored storage-state file (`auth:`) or `${ENV}` values from the project's seed/example config. Never real credentials, never read `.env*`.
6. Electron apps or an already-open browser: `--cdp <endpoint>`.

Needs Playwright in the app's own devDependencies. Doc: `docs/drive.md`.
