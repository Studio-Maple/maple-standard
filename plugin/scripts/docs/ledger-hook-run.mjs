#!/usr/bin/env node
/**
 * ledger-hook-run.mjs - launcher the ledger pre-commit stub runs (install-ledger-hook.mjs copies it next to the stub).
 * It picks the check-ledger.mjs to run, so an installed hook does not stay on an old rule set after a plugin update:
 *
 *   1. the newest installed plugin copy (<config dir>/plugins/installed_plugins.json, CLAUDE_CONFIG_DIR else ~/.claude,
 *      key maple-standard@maple-standard), when its version is newer than the one recorded at install time;
 *   2. else the plugin copy recorded at install time (ledger-plugin.json next to this file), when it is still there;
 *   3. else the installed plugin copy of the same version as the recorded one;
 *   4. else the embedded copy next to this file.
 *
 * A plugin copy OLDER than the recorded version is never used (no downgrade). A chosen copy that does not parse falls back
 * to the embedded copy with one stderr line. The checker runs as a child process and its exit code is this launcher's.
 * Self-contained (node builtins only). Arguments are passed to check-ledger.mjs unchanged.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const KEY = "maple-standard@maple-standard";
export const RECORD = "ledger-plugin.json";
export const checkerIn = (root) => join(root, "scripts", "docs", "check-ledger.mjs");

const semverKey = (v) => String(v ?? "").split(/[-+]/)[0].split(".").map((n) => parseInt(n, 10) || 0);
/** Is version a strictly newer than b? */
export function newer(a, b) {
  const x = semverKey(a), y = semverKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

/** The newest installed plugin copy that has a checker: { version, path } or null. Never throws. */
export function installedChecker(env = process.env) {
  const cfg = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const entries = readJson(join(cfg, "plugins", "installed_plugins.json"))?.plugins?.[KEY];
  let best = null;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.installPath !== "string" || !existsSync(checkerIn(e.installPath))) continue;
    if (!best || newer(e.version, best.version)) best = { version: e.version, path: resolve(checkerIn(e.installPath)) };
  }
  return best;
}

/** Which checker to run: { path, source: "plugin" | "recorded" | "embedded" }. `dir` is the maple-hooks dir. Never throws. */
export function chooseChecker({ env = process.env, dir = HERE } = {}) {
  const embedded = { path: join(dir, "check-ledger.mjs"), source: "embedded" };
  try {
    const rec = readJson(join(dir, RECORD)), inst = installedChecker(env);
    const recorded = typeof rec?.root === "string" && existsSync(checkerIn(rec.root)) ? { path: resolve(checkerIn(rec.root)), source: "recorded" } : null;
    if (inst && (!rec?.version || newer(inst.version, rec.version))) return { path: inst.path, source: "plugin" };
    if (recorded) return recorded;
    if (inst && !newer(rec.version, inst.version)) return { path: inst.path, source: "plugin" };
  } catch { /* fall through */ }
  return embedded;
}

function main(argv) {
  const embedded = join(HERE, "check-ledger.mjs");
  let pick = chooseChecker();
  if (pick.source !== "embedded" && spawnSync(process.execPath, ["--check", pick.path], { stdio: "ignore" }).status !== 0) {
    process.stderr.write(`maple-hooks: ${pick.path} does not load; using the embedded checker\n`);
    pick = { path: embedded, source: "embedded" };
  }
  if (process.env.MAPLE_LEDGER_HOOK_TRACE === "1") process.stderr.write(`maple-hooks: checker = ${pick.source} (${pick.path})\n`);
  const r = spawnSync(process.execPath, [pick.path, ...argv], { stdio: "inherit" });
  if (r.error || r.status === null) { process.stderr.write(`maple-hooks: could not run ${pick.path}: ${r.error?.message ?? "killed"}\n`); return 1; }
  return r.status;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
