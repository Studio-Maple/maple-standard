#!/usr/bin/env node
// SessionStart hook: keep an INSTALLED ledger pre-commit hook current (docs/ledger-flow.md). The hook in an intent repo
// runs its own copy of check-ledger.mjs, so a plugin update that changes the rules would otherwise leave that copy on the
// old rule set. For the session's repo and the project's intent repo (desk.json / maple.config.json docs.intentRepo) this
// refreshes the stub and its copies when they differ from this plugin's. It never installs a hook where there is none,
// never takes over a core.hooksPath that points elsewhere, and never replaces copies written by a newer plugin.
// Budget: 3 seconds in all. Fail OPEN: any error -> one stderr line, exit 0, no output.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { refresh } from "../scripts/docs/install-ledger-hook.mjs";
import { intentLedgerDir } from "../scripts/docs/lib/intent.mjs";

const BUDGET_MS = 3000;

/** @returns {{ repo:string, refreshed?:boolean, skipped?:string, problems?:string[] }[]} */
export function run(input, { deadline = Date.now() + BUDGET_MS, refreshFn = refresh } = {}) {
  const cwd = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  if (input?.agent_id) return [];
  let root = cwd;
  try { root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim() || cwd; } catch { /* not a git repo: the intent repo may still be one */ }
  const repos = [root];
  const intent = intentLedgerDir(root);
  if (intent) repos.push(intent);
  const out = [];
  for (const repo of repos) {
    if (Date.now() >= deadline) { out.push({ repo, skipped: "time budget reached" }); continue; }
    try { out.push({ repo, ...refreshFn(repo) }); } catch (e) { out.push({ repo, skipped: `not a git repo or git failed (${String(e?.message ?? e).split("\n")[0]})` }); }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", () => {
    try {
      const bad = run(buf.trim() ? JSON.parse(buf) : {}).filter((r) => r.problems?.length);
      if (bad.length) process.stderr.write(`ledger-hook-refresh: could not refresh the ledger pre-commit hook; allowed (${bad.map((b) => `${b.repo}: ${b.problems.join("; ")}`).join(" | ")})\n`);
    } catch (e) {
      process.stderr.write(`ledger-hook-refresh: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
