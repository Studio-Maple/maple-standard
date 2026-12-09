#!/usr/bin/env node
// Register / remove the boot-resume logon task (docs/boot-resume.md, D097).
//   node install-boot-task.mjs [--uninstall] [--dry-run]
// Task MapleBootResume: runs boot-resume.mjs at logon of the current user (hidden window, 30 s delay so the desktop settles).
// Needs no admin (PowerShell Register-ScheduledTask, AtLogOn trigger for the current user). Register it from the MAIN checkout, not a worktree.
// --dry-run prints the PowerShell call and runs nothing. Exit 0 ok, 1 registration failed / refused, 2 bad arguments.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TASK_NAME, parseArgs } from "./lib.mjs";

const USAGE = "usage: install-boot-task.mjs [--uninstall] [--dry-run]";

/**
 * The PowerShell that registers (or removes) the task. schtasks /SC ONLOGON needs admin ("Access is denied");
 * Register-ScheduledTask with an AtLogOn trigger for the current user does not. conhost --headless: no console flash at logon.
 */
export function buildScript(uninstall = false, script = fileURLToPath(new URL("./boot-resume.mjs", import.meta.url)), node = process.execPath) {
  if (uninstall) return `Unregister-ScheduledTask -TaskName ${TASK_NAME} -Confirm:$false`;
  const arg = `--headless "${node}" "${resolve(script)}"`.replace(/'/g, "''");
  return [
    `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '${arg}'`,
    "$t = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME",
    "$t.Delay = 'PT30S'",
    `Register-ScheduledTask -TaskName ${TASK_NAME} -Action $a -Trigger $t -Force | Out-Null`,
  ].join("; ");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { opts, error } = parseArgs(process.argv.slice(2), { flags: ["--uninstall", "--dry-run"] });
  if (error) { console.error(`install-boot-task: ${error}\n${USAGE}`); process.exit(2); }
  if (opts.help) { console.log(`${USAGE}\nRegisters the ${TASK_NAME} logon task (or removes it with --uninstall). --dry-run only prints.`); process.exit(0); }
  const ps = buildScript(Boolean(opts.uninstall));
  if (opts["dry-run"]) { console.log("[dry-run] powershell -NoProfile -Command " + ps); process.exit(0); }
  if (!opts.uninstall && /[\\/]\.worktrees[\\/]/.test(fileURLToPath(import.meta.url))) { console.error("install-boot-task: run it from the main checkout, not a worktree (the task would point at a folder that gets removed)"); process.exit(1); }
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
