#!/usr/bin/env node
// Gate rule no-service-role-in-src (maple-standard correction-to-lint loop, D099). Plain script: no dependencies.
// Run: node scripts/rules/no-service-role-in-src.mjs [root]   exit 1 + one line per violation, each ending in the fix.
// Exempt one line with a comment on it or the line above: maple-allow(no-service-role-in-src): <reason>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const rule = {
  name: "no-service-role-in-src",
  // The fix, in one line. This is what the agent reads at the moment it breaks the rule.
  fix: "service_role is server-only: do this in an edge function or server-only route, never in app code under src/",
  pattern: new RegExp("service_role|SERVICE_ROLE", ""),
  extensions: [".ts",".tsx"],
  dirs: ["src"], // where to look, relative to the project root
  skipDirs: new Set(["node_modules", ".git", ".next", "dist", "build", "coverage", ".worktrees", ".maple"]),
  skipFiles: /(\.test\.|\.spec\.|[\\/]scripts[\\/]rules[\\/])/,
};

const ALLOW = new RegExp(`maple-allow\\(${rule.name}\\):\\s*\\S`);

/** Violations in one file's text: [{ line, text }]. */
export function scanText(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  lines.forEach((text, i) => {
    if (!rule.pattern.test(text)) return;
    if (ALLOW.test(text) || (i > 0 && ALLOW.test(lines[i - 1]))) return;
    out.push({ line: i + 1, text: text.trim() });
  });
  return out;
}

/** Violations under root: [{ file, line, text, rule, fix }]. */
export function scan(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) { if (!rule.skipDirs.has(name)) walk(p); continue; }
      if (!rule.extensions.some((e) => name.endsWith(e)) || rule.skipFiles.test(p)) continue;
      for (const v of scanText(readFileSync(p, "utf8"))) out.push({ file: relative(root, p).replaceAll("\\", "/"), ...v, rule: rule.name, fix: rule.fix });
    }
  };
  for (const d of rule.dirs) { const p = join(root, d); try { statSync(p); } catch { continue; } walk(p); }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = process.argv[2] || process.cwd();
  const found = scan(root);
  for (const v of found) console.error(`${v.file}:${v.line}: ${v.rule}: ${v.fix}`);
  process.exitCode = found.length ? 1 : 0;
}
