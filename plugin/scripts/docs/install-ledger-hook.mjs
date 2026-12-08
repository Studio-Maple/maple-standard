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
 *   node install-ledger-hook.mjs [repo ...]   install / repair (idempotent; default: the current repo)
 *   node install-ledger-hook.mjs --check [repo ...]   exit 1 unless installed and current
 *   --force   take over a core.hooksPath that points somewhere else
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKER = join(HERE, "check-ledger.mjs");
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

export function stub(common) {
  return `#!/bin/sh
# pre-commit: ledger flow rule (D096), written by install-ledger-hook.mjs. Do not edit.
# Refuses a commit that adds a violation to any staged tasks.md. Fails CLOSED when the checker or node is missing.
for v in $(git rev-parse --local-env-vars 2>/dev/null); do unset "$v"; done
top="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -n "$top" ] || top="$(pwd)"
prev="${common}/hooks/pre-commit"
if [ -x "$prev" ] && ! grep -q "install-ledger-hook" "$prev" 2>/dev/null; then "$prev" "$@" || exit 1; fi
checker="${common}/maple-hooks/check-ledger.mjs"
if [ ! -f "$checker" ]; then
  echo "maple-hooks: $checker is missing - refusing the commit. Re-run install-ledger-hook.mjs." >&2
  exit 1
fi
node "$checker" --staged --repo "$top" || exit 1
`;
}

export function install(repo, { check = false, force = false } = {}) {
  const common = git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").replace(/[\\]/g, "/");
  const dir = `${common}/maple-hooks`;
  const problems = [];
  let configured = "";
  try { configured = git(repo, "config", "--get", "core.hooksPath").replace(/[\\]/g, "/"); } catch { /* unset */ }
  if (configured && configured !== dir && !force) return { ok: false, problems: [`core.hooksPath is already "${configured}"; use --force to replace it`] };
  if (configured !== dir) problems.push(`core.hooksPath is "${configured || "(unset)"}", expected ${dir}`);
  const hook = join(dir, "pre-commit"), copy = join(dir, "check-ledger.mjs");
  if (!existsSync(hook) || readFileSync(hook, "utf8") !== stub(common)) problems.push(`${hook} is missing or out of date`);
  if (!existsSync(copy) || readFileSync(copy, "utf8") !== readFileSync(CHECKER, "utf8")) problems.push(`${copy} is missing or out of date`);
  if (check || problems.length === 0) return { ok: problems.length === 0, problems };
  mkdirSync(dir, { recursive: true });
  writeFileSync(hook, stub(common), "utf8");
  chmodSync(hook, 0o755);
  copyFileSync(CHECKER, copy);
  execFileSync("git", ["config", "core.hooksPath", dir], { cwd: repo });
  return { ok: true, problems: [], installed: dir };
}

function main(argv) {
  const check = argv.includes("--check"), force = argv.includes("--force");
  const repos = argv.filter((a) => !a.startsWith("--")).map((a) => resolve(a));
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
