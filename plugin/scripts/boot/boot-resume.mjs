#!/usr/bin/env node
// Boot resume (docs/boot-resume.md, D097). Run by a Windows Task Scheduler logon task (install-boot-task.mjs).
//   node boot-resume.mjs [--dry-run] [--dir <state folder>]
// 1. Starts each bridge listed in <state folder>\boot.json ({"bridges":[{"name","startCmd"}]}) ONLY when no claude process
//    is already running in that bridge's folder (the bridge watchdog's process check, with a stricter liveness test so a
//    stale registry entry whose pid was reused after the reboot does not count). Never a second instance, never a restart.
// 2. Writes the boot marker <state folder>\boot-state.json {bootAt, notified:false} (boot-check.mjs hands it to the PM notice).
// --dry-run starts nothing and writes nothing. Exit 0 ok, 2 bad arguments.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProcess } from "../bridge/watchdog.mjs";
import { SAME_BOOT_MS, bootDir, configPath, parseArgs, readJson, statePath, writeJson } from "./lib.mjs";

const USAGE = "usage: boot-resume.mjs [--dry-run] [--dir <state folder>]";

/** True only for a live process that is a claude / node image (a reused pid after reboot is not a bridge). */
export function pidIsClaude(pid) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (e.code !== "EPERM") return false;
  }
  if (process.platform !== "win32") return true;
  const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 15000 });
  return /^"(claude|node)(\.exe)?"/i.test(String(r.stdout).trim());
}

/** Opens the bridge's own start script in a new console window (a bridge is an interactive claude session). */
export function launch(startCmd) {
  const child = spawn("cmd.exe", ["/c", "start", `"${basename(startCmd)}"`, `"${startCmd}"`], { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: true });
  child.unref();
}

/**
 * Core. Returns { actions:[{name, action:"start"|"skip-running"|"skip-missing"|"skip-invalid", detail}], marker }.
 * deps: processCheck(folder), launch(startCmd), exists(path), now() (all replaceable in tests).
 */
export function run(opts, deps = {}) {
  const dir = bootDir(opts.dir);
  const now = (deps.now ?? (() => new Date()))();
  const processCheck = deps.processCheck ?? ((folder) => checkProcess(folder, { alive: pidIsClaude }));
  const doLaunch = deps.launch ?? launch;
  const exists = deps.exists ?? existsSync;
  const cfg = readJson(configPath(dir));
  const bridges = Array.isArray(cfg?.bridges) ? cfg.bridges : [];
  const actions = [];
  const started = new Set();
  for (const b of bridges) {
    const name = typeof b?.name === "string" && b.name ? b.name : "(unnamed)";
    if (typeof b?.startCmd !== "string" || !b.startCmd.trim()) { actions.push({ name, action: "skip-invalid", detail: "no startCmd" }); continue; }
    const startCmd = resolve(b.startCmd);
    const key = startCmd.toLowerCase();
    if (started.has(key)) { actions.push({ name, action: "skip-running", detail: "listed twice" }); continue; }
    if (!exists(startCmd)) { actions.push({ name, action: "skip-missing", detail: `${startCmd} not found` }); continue; }
    const running = processCheck(dirname(startCmd));
    if (running.ok) { actions.push({ name, action: "skip-running", detail: running.detail }); continue; }
    started.add(key);
    if (!opts["dry-run"]) doLaunch(startCmd);
    actions.push({ name, action: "start", detail: startCmd });
  }
  let marker = null;
  const prev = readJson(statePath(dir));
  const prevAt = Date.parse(prev?.bootAt ?? "");
  const sameBurst = !Number.isNaN(prevAt) && now.getTime() - prevAt < SAME_BOOT_MS;
  if (!sameBurst) {
    marker = { bootAt: now.toISOString(), notified: false };
    if (!opts["dry-run"]) writeJson(statePath(dir), marker);
  }
  return { actions, marker, dir };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { opts, error } = parseArgs(process.argv.slice(2), { flags: ["--dry-run"], valued: ["--dir"] });
  if (error) { console.error(`boot-resume: ${error}\n${USAGE}`); process.exit(2); }
  if (opts.help) { console.log(`${USAGE}\nStarts the bridges in boot.json that are not running, then writes the boot marker. --dry-run changes nothing.`); process.exit(0); }
  const r = run(opts);
  const tag = opts["dry-run"] ? "[dry-run] " : "";
  console.log(`${tag}boot-resume (state folder ${r.dir})`);
  if (!r.actions.length) console.log(`  no bridges configured (${configPath(r.dir)})`);
  for (const a of r.actions) console.log(`  ${a.action === "start" ? (opts["dry-run"] ? "would start" : "started") : a.action}: ${a.name} - ${a.detail}`);
  console.log(r.marker ? `  ${opts["dry-run"] ? "would write" : "wrote"} boot marker bootAt=${r.marker.bootAt} notified=false` : "  boot marker already written for this boot, left as is");
}
