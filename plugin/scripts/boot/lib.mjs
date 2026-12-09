// Shared bits for boot resume (docs/boot-resume.md, D097): the local state folder, strict argument parsing, JSON files.
// Folder-specific values (which bridges to start) live ONLY in the local boot.json, never in the plugin.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const TASK_NAME = "MapleBootResume";
export const SAME_BOOT_MS = 10 * 60000; // a second logon-task run within this window is the same boot burst

/** %LOCALAPPDATA%\MapleLens (override: --dir, then MAPLE_BOOT_DIR). */
export const bootDir = (opt, env = process.env) => resolve(opt || env.MAPLE_BOOT_DIR || join(env.LOCALAPPDATA || "", "MapleLens"));
export const configPath = (dir) => join(dir, "boot.json");
export const statePath = (dir) => join(dir, "boot-state.json");

/**
 * Strict args: `flags` are booleans, `valued` take one value. Unknown flag, a stray positional or a missing value is an
 * error (the caller exits 2); --help is always accepted (the caller exits 0). Returns { opts } or { error }.
 */
export function parseArgs(argv, { flags = [], valued = [] } = {}) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (flags.includes(a)) opts[a.slice(2)] = true;
    else if (valued.includes(a)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) return { error: `${a} needs a value` };
      opts[a.slice(2)] = argv[++i];
    } else return { error: `unknown argument "${a}"` };
  }
  return { opts };
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}
