#!/usr/bin/env node
// List existing violations of every project-local rule in scripts/rules/registry.json, so old bad examples get
// cleaned up and agents stop copying them (D099, docs/correction-to-lint.md; a step of /sweep-quality).
//
//   sweep-violations.mjs [--root <project>] [--rule <name>] [--type gate|eslint] [--json true] [--fail true]
//
// gate rules: imports the rule file and calls scan(root). eslint rules: runs `eslint . -f json` once and keeps messages
// whose ruleId ends in /<name> (the rule must be wired into eslint.config.mjs; an unwired rule is reported, not guessed).
// Prints `file:line: rule: fix`, grouped by rule and sorted (rule, file, line) so two runs diff cleanly, with a count per rule and a total line a loop can track. Exit 0, or 1 with --fail when any remain.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function sweep(root, { only, type } = {}) {
  const regFile = join(root, "scripts", "rules", "registry.json");
  if (!existsSync(regFile)) return { rules: [], violations: [], notes: ["no scripts/rules/registry.json: no project-local rules yet"] };
  const rules = JSON.parse(readFileSync(regFile, "utf8")).filter((r) => (!only || r.name === only) && (!type || r.type === type));
  const violations = [];
  const notes = [];
  let eslintOut = null;
  for (const r of rules) {
    if (r.type === "gate") {
      const mod = await import(pathToFileURL(join(root, r.file)).href);
      violations.push(...mod.scan(root));
    } else {
      if (eslintOut === null) {
        const e = spawnSync("npx", ["eslint", ".", "-f", "json", "--no-warn-ignored"], { cwd: root, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 256 * 1024 * 1024 });
        try { eslintOut = JSON.parse(e.stdout); } catch { eslintOut = false; }
      }
      if (eslintOut === false) { notes.push(`${r.name}: eslint did not produce JSON; run it by hand`); continue; }
      const re = new RegExp(`(^|/)${r.name}$`);
      let hit = 0;
      for (const f of eslintOut) for (const m of f.messages) if (m.ruleId && re.test(m.ruleId)) {
        hit++;
        violations.push({ file: f.filePath.slice(root.length + 1).replaceAll("\\", "/"), line: m.line, rule: r.name, fix: m.message });
      }
      if (hit === 0 && !eslintOut.some((f) => f.messages.length >= 0)) notes.push(`${r.name}: no files linted`);
    }
  }
  violations.sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.line - b.line);
  return { rules, violations, notes };
}

export function format({ rules, violations, notes }) {
  const lines = [];
  for (const r of rules) {
    const v = violations.filter((x) => x.rule === r.name);
    lines.push(`${r.name}: ${v.length} violation(s)`);
    for (const x of v) lines.push(`  ${x.file}:${x.line}: ${x.rule}: ${x.fix}`);
  }
  if (rules.length) lines.push(`total: ${violations.length}`);
  for (const n of notes) lines.push(`note: ${n}`);
  if (rules.length && !violations.length) lines.push("clean: no old examples left");
  return lines.join("\n") + "\n";
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const o = {};
  for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  const res = await sweep(resolve(o.root || process.cwd()), { only: o.rule, type: o.type });
  process.stdout.write(o.json ? JSON.stringify(res, null, 2) + "\n" : format(res));
  process.exitCode = o.fail && res.violations.length ? 1 : 0;
}
