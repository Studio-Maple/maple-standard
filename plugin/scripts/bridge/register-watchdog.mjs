#!/usr/bin/env node
// Register / remove the watchdog as a Windows Task Scheduler job (one per bridge folder, every N minutes, hidden window).
//   node register-watchdog.mjs --folder <bridge folder> [--every 10] [--remove] [--print]
// Task name: MapleBridgeWatchdog-<folder name>. Needs no admin (runs as the current user, only while logged in).
import { spawnSync } from "node:child_process";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBridge } from "./lib.mjs";

export const taskName = (folder) => `MapleBridgeWatchdog-${basename(resolve(folder))}`;

export function buildArgs(folder, every = 10) {
  const wd = fileURLToPath(new URL("./watchdog.mjs", import.meta.url));
  // conhost --headless: no console window flashing every run.
  const tr = `conhost.exe --headless "${process.execPath}" "${wd}" --folder "${resolve(folder)}"`;
  return ["/Create", "/TN", taskName(folder), "/SC", "MINUTE", "/MO", String(every), "/TR", tr, "/F"];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const get = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
  const folder = get("--folder");
  if (!folder || !loadBridge(folder)) { console.error("usage: register-watchdog.mjs --folder <folder with bridge.json> [--every 10] [--remove] [--print]"); process.exit(64); }
  const args = a.includes("--remove") ? ["/Delete", "/TN", taskName(folder), "/F"] : buildArgs(folder, Number(get("--every", 10)));
  if (a.includes("--print")) { console.log("schtasks " + args.join(" ")); process.exit(0); }
  const r = spawnSync("schtasks", args, { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
