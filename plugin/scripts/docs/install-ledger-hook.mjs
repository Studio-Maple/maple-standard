#!/usr/bin/env node
/**
 * install-ledger-hook.mjs - install the ledger flow rule (D096, #T944) as a git pre-commit hook in an intent repo
 * (a plain git repo holding tasks.md, e.g. maplelens-intent, caller-intent, or the merged MapleIntent with one folder per app).
 *
 * Same pattern as prepush/install-hooks.mjs: an ABSOLUTE core.hooksPath into the git COMMON dir (<common>/maple-hooks), so
 * every worktree of the clone is covered. The stub runs a copy of check-ledger.mjs kept next to it (self-contained: it keeps
 * working when the plugin cache moves) in --staged mode: every staged file named tasks.md, at any depth, is compared with
 * its HEAD version and the commit is REFUSED when it adds a violation. Pre-existing violations never block a commit.
 * A missing node or missing checker refuses (fail closed). A pre-existing .git/hooks/pre-commit keeps running first.
 *
 * Staying current: the stub runs the checker through ledger-hook-run.mjs (also copied next to it), which prefers the newest
 * installed plugin copy of check-ledger.mjs over the embedded one (see that file), and ledger-plugin.json records the plugin
 * root and version that installed. The SessionStart hook hooks/ledger-hook-refresh.mjs calls refresh() below, which rewrites
 * a stale stub and stale copies of an EXISTING install. A stub from before this (no launcher) keeps working as it is.
 *
 *   node install-ledger-hook.mjs [repo ...]   install / repair (idempotent; default: the current repo)
 *   node install-ledger-hook.mjs --check [repo ...]   exit 1 unless installed and current
 *   --force   take over a core.hooksPath that points somewhere else (its pre-commit, if any, is chained, not lost)
 *   --help, -h   print usage, exit 0, write nothing. Unknown flags and non-directory arguments: usage, exit 2, write nothing.
 *
 * A pre-commit that is not this installer's (no marker line) is NEVER overwritten: it is moved to <common>/maple-hooks/pre-commit.prev
 * (or, for a core.hooksPath elsewhere, referenced in place) and the stub runs it FIRST, failing the commit when it fails. The stub
 * records the chained path in a marker comment, so re-running neither chains itself nor loses the chained hook.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RECORD, newer } from "./ledger-hook-run.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKER = join(HERE, "check-ledger.mjs"), RUNNER = join(HERE, "ledger-hook-run.mjs");
const PLUGIN_ROOT = resolve(HERE, "..", "..");
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
/** This plugin's version ("" when unreadable). */
export const ownVersion = () => String(readJson(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"))?.version ?? "");
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();

const MARK = "# maple-ledger-hook:";
const CHAIN = "# maple-ledger-chain: ";

export function stub(common, chain = "") {
  return `#!/bin/sh
${MARK} ledger flow rule (D096) and owner-session rule (D098), written by install-ledger-hook.mjs. Do not edit.
# Refuses a commit that adds a violation to any staged tasks.md. Fails CLOSED when the checker or node is missing.
${chain ? `${CHAIN}${chain}
` : ""}for v in $(git rev-parse --local-env-vars 2>/dev/null); do unset "$v"; done
top="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -n "$top" ] || top="$(pwd)"
prev="${common}/hooks/pre-commit"
if [ -x "$prev" ] && ! grep -q "install-ledger-hook" "$prev" 2>/dev/null; then "$prev" "$@" || exit 1; fi
${chain ? `chain="${chain}"
if [ ! -f "$chain" ]; then
  echo "maple-hooks: chained hook $chain is missing - refusing the commit. Re-run install-ledger-hook.mjs." >&2
  exit 1
fi
"$chain" "$@" || exit 1
` : ""}checker="${common}/maple-hooks/check-ledger.mjs"
if [ ! -f "$checker" ]; then
  echo "maple-hooks: $checker is missing - refusing the commit. Re-run install-ledger-hook.mjs." >&2
  exit 1
fi
runner="${common}/maple-hooks/ledger-hook-run.mjs"
if [ -f "$runner" ]; then
  node "$runner" --staged --repo "$top" || exit 1
else
  node "$checker" --staged --repo "$top" || exit 1
fi
`;
}

const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : null);
const isOwn = (txt) => txt !== null && txt.includes(MARK);
const chainOf = (txt) => { const m = txt && txt.match(/^# maple-ledger-chain: (.+)$/m); return m ? m[1].trim() : ""; };

export function install(repo, { check = false, force = false } = {}) {
  const common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").replace(/\\/g, "/");
  const dir = `${common}/maple-hooks`;
  const problems = [];
  let configured = "";
  try { configured = git(repo, "config", "--get", "core.hooksPath").replace(/\\/g, "/"); } catch { /* unset */ }
  if (configured && configured !== dir && !force) return { ok: false, problems: [`core.hooksPath is already "${configured}"; use --force to replace it (its pre-commit, if any, is chained)`] };
  if (configured !== dir) problems.push(`core.hooksPath is "${configured || "(unset)"}", expected ${dir}`);
  const hook = join(dir, "pre-commit"), prevFile = join(dir, "pre-commit.prev"), copy = join(dir, "check-ledger.mjs"), runner = join(dir, "ledger-hook-run.mjs");
  const existing = read(hook);
  let chain = "", moveForeign = false;
  if (isOwn(existing)) chain = chainOf(existing);
  else if (existing !== null) {
    if (existsSync(prevFile)) return { ok: false, problems: [`${hook} is not the ledger stub and ${prevFile} already exists; refusing to overwrite either. Resolve by hand`] };
    chain = prevFile.replace(/\\/g, "/"); moveForeign = true;
    problems.push(`${hook} is a foreign pre-commit; it must be chained`);
  }
  if (configured && configured !== dir) {
    const base = resolve(git(repo, "rev-parse", "--show-toplevel"), configured);
    const other = join(base, "pre-commit"), otherTxt = read(other);
    if (otherTxt !== null && !isOwn(otherTxt)) {
      if (chain) return { ok: false, problems: [`both ${hook} and ${other} hold a foreign pre-commit; cannot chain two. Resolve by hand`] };
      chain = other.replace(/\\/g, "/");
    }
  }
  if (!moveForeign && (existing === null || existing !== stub(common, chain))) problems.push(`${hook} is missing or out of date`);
  if (!existsSync(copy) || readFileSync(copy, "utf8") !== readFileSync(CHECKER, "utf8")) problems.push(`${copy} is missing or out of date`);
  if (!existsSync(runner) || readFileSync(runner, "utf8") !== readFileSync(RUNNER, "utf8")) problems.push(`${runner} is missing or out of date`);
  if (check || problems.length === 0) return { ok: problems.length === 0, problems };
  mkdirSync(dir, { recursive: true });
  if (moveForeign) { renameSync(hook, prevFile); chmodSync(prevFile, 0o755); }
  writeFileSync(hook, stub(common, chain), "utf8");
  chmodSync(hook, 0o755);
  copyFileSync(CHECKER, copy);
  copyFileSync(RUNNER, runner);
  writeFileSync(join(dir, RECORD), `${JSON.stringify({ root: PLUGIN_ROOT.replace(/\\/g, "/"), version: ownVersion() }, null, 2)}\n`, "utf8");
  execFileSync("git", ["config", "core.hooksPath", dir], { cwd: repo });
  return { ok: true, problems: [], installed: dir, chained: chain || undefined };
}

/**
 * Repair an EXISTING install whose stub or copies differ from this plugin's (the SessionStart path). Never installs where there
 * is no ledger stub, never takes over a core.hooksPath elsewhere, never replaces copies written by a NEWER plugin version.
 * @returns {{ ok:boolean, refreshed:boolean, skipped?:string, problems?:string[] }}
 */
export function refresh(repo, { version = ownVersion() } = {}) {
  const common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").replace(/\\/g, "/");
  const dir = `${common}/maple-hooks`;
  if (!isOwn(read(join(dir, "pre-commit")))) return { ok: true, refreshed: false, skipped: "no ledger hook installed" };
  let configured = "";
  try { configured = git(repo, "config", "--get", "core.hooksPath").replace(/\\/g, "/"); } catch { /* unset */ }
  if (configured !== dir) return { ok: true, refreshed: false, skipped: "core.hooksPath does not point at the ledger hook" };
  const rec = readJson(join(dir, RECORD));
  if (rec?.version && newer(rec.version, version)) return { ok: true, refreshed: false, skipped: `installed by a newer plugin (${rec.version})` };
  if (install(repo, { check: true }).ok) return { ok: true, refreshed: false };
  const res = install(repo);
  return res.ok ? { ok: true, refreshed: true } : { ok: false, refreshed: false, problems: res.problems };
}

const USAGE = `usage: node install-ledger-hook.mjs [--check] [--force] [repo ...]
  (no repo: the current repo)  --check: verify only  --force: take over a core.hooksPath elsewhere (chains its pre-commit)
  --help, -h: this text`;

/** Pure parse: no filesystem writes. Returns { help } | { error } | { check, force, repos }. */
export function parseArgs(argv) {
  const out = { check: false, force: false, repos: [], help: false };
  for (const a of argv) {
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--check") out.check = true;
    else if (a === "--force") out.force = true;
    else if (a.startsWith("-")) return { error: `unknown option: ${a}` };
    else {
      const p = resolve(a);
      if (!existsSync(p) || !statSync(p).isDirectory()) return { error: `not a directory: ${a}` };
      out.repos.push(p);
    }
  }
  return out;
}

function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) { console.error(`${parsed.error}
${USAGE}`); return 2; }
  if (parsed.help) { console.log(USAGE); return 0; }
  const { check, force, repos } = parsed;
  if (!repos.length) repos.push(process.cwd());
  let code = 0;
  for (const r of repos) {
    let res;
    try { res = install(r, { check, force }); } catch (e) { res = { ok: false, problems: [`not a git repo or git failed: ${e.message}`] }; }
    if (res.ok) console.log(`${r}: ledger pre-commit ${check ? "ok" : "installed"}`);
    else { code = 1; console.error(`${r}: ${res.problems.join("; ")}`); }
  }
  return code;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
