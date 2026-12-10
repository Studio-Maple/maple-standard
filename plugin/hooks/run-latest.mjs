#!/usr/bin/env node
// Live plugin updates: run a plugin script from the NEWEST installed copy of this plugin, not from the
// versioned cache dir Claude Code resolved ${CLAUDE_PLUGIN_ROOT} to at session start.
//
//   node "${CLAUDE_PLUGIN_ROOT}/hooks/run-latest.mjs" hooks/guard.mjs [args...]
//
// The newest root comes from <config dir>/plugins/installed_plugins.json (CLAUDE_CONFIG_DIR, else ~/.claude),
// key maple-standard@maple-standard. It is only used when THIS launcher lives in the same versioned cache
// dir (sibling of that install), so a --plugin-dir / repo checkout is never redirected into the cache.
// Anything unreadable, missing or odd falls back to this launcher's own root.
//
// The target runs IN-PROCESS (dynamic import, argv rewritten to the target so its "am I the entry point"
// guards pass), so stdin, stdout, stderr and the exit code are the hook's own, and overhead is one small
// JSON read. CLAUDE_PLUGIN_ROOT is set to the chosen root for the target and its children.
// Desk runs (C28): with env MAPLE_DESK_RUN=1 (set by the desk for its floor-lane headless runs) every hook under hooks/
// exits 0 with no output EXCEPT the safety hooks: hooks/guard.mjs, anything under hooks/guards/, and hooks/scrub-secrets.mjs.
// Scripts under scripts/ (slash-command helpers) are never skipped. See docs/session-tickets.md.
// Fail-safe: if the newest copy fails to LOAD (syntax error, broken import, throw before it reads stdin),
// one line goes to stderr and the launcher's own copy of the script runs instead, so a guard never silently
// drops out. A newest-copy failure after the hook started reading input is the hook's own behaviour,
// unchanged from running it directly.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const KEY = "maple-standard@maple-standard";
const OWN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const semverKey = (v) => String(v ?? "").split(/[-+]/)[0].split(".").map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = semverKey(a), y = semverKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
// Same directory? The cheap spelled-path compare first; only when it differs, compare real paths (8.3 short names, symlinks, case),
// so the common case costs no filesystem calls.
const spelled = (p) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();
const real = (p) => { try { return realpathSync.native(resolve(p)).replace(/[\\/]+$/, "").toLowerCase(); } catch { return spelled(p); } };
const same = (a, b) => spelled(a) === spelled(b) || real(a) === real(b);

/** Newest installed root for this plugin, or null (use own root). Never throws. */
export function newestRoot(env = process.env, ownRoot = OWN_ROOT) {
  try {
    const cfg = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const json = JSON.parse(readFileSync(join(cfg, "plugins", "installed_plugins.json"), "utf8"));
    const entries = Array.isArray(json?.plugins?.[KEY]) ? json.plugins[KEY] : [];
    let best = null;
    for (const e of entries) {
      if (!e || typeof e.installPath !== "string" || !existsSync(e.installPath)) continue;
      if (!same(dirname(e.installPath), dirname(ownRoot))) continue; // not a sibling cache copy: leave dev checkouts alone
      if (!best || newer(e.version, best.version)) best = e;
    }
    return best ? resolve(best.installPath) : null;
  } catch {
    return null;
  }
}

/** Safety hooks that keep running in a desk run (MAPLE_DESK_RUN=1). Everything else under hooks/ is skipped. */
export function skippedInDeskRun(rel, env = process.env) {
  if (env.MAPLE_DESK_RUN !== "1") return false;
  const p = String(rel).replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p.startsWith("hooks/")) return false;
  return !(p === "hooks/guard.mjs" || p === "hooks/scrub-secrets.mjs" || p.startsWith("hooks/guards/"));
}

async function main() {
  const [rel, ...rest] = process.argv.slice(2);
  if (!rel) { process.stderr.write("run-latest: usage: run-latest.mjs <hooks|scripts>/<file>.mjs [args...]\n"); return 2; }
  if (skippedInDeskRun(rel)) return 0;
  const newest = newestRoot();
  const roots = newest && !same(newest, OWN_ROOT) ? [newest, OWN_ROOT] : [OWN_ROOT];
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const target = resolve(root, rel);
    if (!existsSync(target) || !target.startsWith(root + sep)) {
      if (i < roots.length - 1) continue; // newest lacks it: use own copy
      process.stderr.write(`run-latest: ${rel} not found in ${root}\n`);
      return 2;
    }
    process.env.CLAUDE_PLUGIN_ROOT = root;
    process.argv = [process.argv[0], target, ...rest];
    try {
      await import(pathToFileURL(target).href);
      return undefined; // the target owns exit code (process.exitCode / process.exit)
    } catch (err) {
      if (i < roots.length - 1) {
        process.stderr.write(`run-latest: newest copy (${root}) failed to load ${rel}: ${err?.message ?? err}; falling back to ${OWN_ROOT}\n`);
        continue;
      }
      throw err;
    }
  }
  return undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { if (code !== undefined) process.exitCode = code; }, (err) => {
    process.stderr.write(`run-latest: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  });
}
