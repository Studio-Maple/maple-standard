---
type: guide
title: Boot resume (logon task)
description: after a reboot the owner's Telegram bridges start by themselves and a boot marker lets a scheduled task send the PMs a resume notice. Scripts, local config, the logon task.
tags: [windows, telegram, bridges, scheduler]
timestamp: 2026-12-09
audience: the owner and any agent wiring or debugging the boot task
authoritative_for: [boot-resume.mjs, boot-check.mjs, install-boot-task.mjs, boot.json, boot-state.json, the MapleBootResume logon task]
code: [plugin/scripts/boot/lib.mjs, plugin/scripts/boot/boot-resume.mjs, plugin/scripts/boot/boot-check.mjs, plugin/scripts/boot/install-boot-task.mjs, plugin/scripts/hooks/boot.test.mjs]
---
# Boot resume

Owner-approved 2026-12-09 ([[decisions]] D097, part 2): after a reboot, bridges start and the PMs get a resume notice automatically.
Related: [[telegram-bridges]] (the process check is the bridge watchdog's).

## Local config (never in the plugin)

`%LOCALAPPDATA%\MapleLens\boot.json`: `{"bridges":[{"name":"...","startCmd":"<abs path of the bridge's start.cmd>"}]}`. Folder-specific
values live only here. State folder override: `--dir` or `MAPLE_BOOT_DIR`.

## Scripts (`plugin/scripts/boot/`)

- `boot-resume.mjs [--dry-run]`: run at logon. For each bridge, starts its `startCmd` in a new console window **only if** no claude
  process is running in that folder (watchdog `checkProcess`, with a liveness test that also requires the pid to be a claude/node
  image, so a pid reused after the reboot does not hide a dead bridge). Never a second instance, never restarts a running one,
  lists the same script once. Then writes `boot-state.json` `{bootAt, notified:false}`; a second run within 10 min keeps the marker.
  `--dry-run` starts and writes nothing.
- `boot-check.mjs`: prints `NOTIFY <bootAt>` once and sets `notified:true` while a marker with `notified:false` exists, else `OK`.
  A scheduled Claude Desktop task calls it and sends the PM resume notices.
- `install-boot-task.mjs [--uninstall] [--dry-run]`: registers Task Scheduler job `MapleBootResume` through PowerShell `Register-ScheduledTask` (`schtasks /SC ONLOGON` needs admin; this does not) (at logon of the current user,
  30 s delay, hidden via `conhost --headless`). Strict args: `--help` exits 0, an unknown flag exits 2. Run it from the main
  checkout, not a worktree (it refuses).

Limit: the job runs only when the owner logs in to Windows.
