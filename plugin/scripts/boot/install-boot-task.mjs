#!/usr/bin/env node
// Register / remove the boot-resume logon task (docs/boot-resume.md, D097).
//   node install-boot-task.mjs [--uninstall] [--dry-run]
// Task MapleBootResume: runs boot-resume.mjs at logon of the current user (hidden window, 30 s delay so the desktop settles).
// Needs no admin when the task is only for the current user. Register it from the MAIN checkout, not a worktree.
// --dry-run prints the schtasks call and runs nothing. Exit 0 ok, 1 schtasks failed / refused, 2 bad arguments.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TASK_NAME, parseArgs } from "./lib.mjs";

const USAGE = "usage: install-boot-task.mjs [--uninstall] [--dry-run]";

export function buildArgs(uninstall = false, script = fileURLToPath(new URL("./boot-resume.mjs", import.meta.url)), node = process.execPath) {
  if (uninstall) return ["/Delete", "/TN", TASK_NAME, "/F"];
  // conhost --headless: no console window flashing at logon.
  const tr = `conhost.exe --headless "${node}" "${resolve(script)}"`;
  return ["/Create", "/TN", TASK_NAME, "/SC", "ONLOGON", "/DELAY", "0000:30", "/TR", tr, "/F"];
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { opts, error } = parseArgs(process.argv.slice(2), { flags: ["--uninstall", "--dry-run"] });
  if (error) { console.error(`install-boot-task: ${error}\n${USAGE}`); process.exit(2); }
  if (opts.help) { console.log(`${USAGE}\nRegisters the ${TASK_NAME} logon task (or removes it with --uninstall). --dry-run only prints.`); process.exit(0); }
  const args = buildArgs(Boolean(opts.uninstall));
  if (opts["dry-run"]) { console.log("[dry-run] schtasks " + args.join(" ")); process.exit(0); }
  if (!opts.uninstall && /[\\/]\.worktrees[\\/]/.test(fileURLToPath(import.meta.url))) { console.error("install-boot-task: run it from the main checkout, not a worktree (the task would point at a folder that gets removed)"); process.exit(1); }
  const r = spawnSync("schtasks", args, { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
