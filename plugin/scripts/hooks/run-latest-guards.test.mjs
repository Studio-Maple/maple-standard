#!/usr/bin/env node
/**
 * run-latest-guards.test.mjs — the launcher form must not change any guard verdict. For every
 * `node "$CLAUDE_PLUGIN_ROOT/hooks/run-latest.mjs" scripts/X.mjs ARGS` line in plugin/commands and plugin/skills, the
 * pre-0.31.0 form (`node <root>/scripts/X.mjs ARGS`) and the launcher form (`node <root>/hooks/run-latest.mjs scripts/X.mjs ARGS`)
 * are run through guard.mjs evaluate() (Bash and PowerShell) and must get the same deny / ask / allow category,
 * plus a few sanctioned-script cases written out by hand. Run: node plugin/scripts/hooks/run-latest-guards.test.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate } from "../../hooks/guard.mjs";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOT = PLUGIN.split("\\").join("/");
const cwd = mkdtempSync(join(tmpdir(), "run-latest-guards-"));
const cases = new Set();
for (const dir of ["commands", "skills"]) {
  const files = readdirSync(join(PLUGIN, dir), { recursive: true }).filter((f) => f.endsWith(".md")).map((f) => join(PLUGIN, dir, f));
  for (const f of files) {
    for (const m of readFileSync(f, "utf8").matchAll(/node "\$(?:env:)?CLAUDE_PLUGIN_ROOT\/hooks\/run-latest\.mjs" (scripts\/[^\s"`]+\.mjs)([^`\n]*)/g)) {
      cases.add(`${m[1]}${m[2].replace(/\s*\|.*$/, "").replace(/\s+#.*$/, "")}`.trim());
    }
  }
}
for (const c of [
  "scripts/secrets/maple-secret.mjs run --env TOKEN=Some-Target -- npx wrangler pages deploy dist",
  "scripts/secrets/maple-secret.mjs exists Some-Target",
  "scripts/predeploy/run.mjs prune --dry-run",
  "scripts/predeploy/run.mjs doctor --json",
  "scripts/loops/budget.mjs end --root .",
  "scripts/docs/task.mjs add Title --planned 2026-12-20 --by pm-x",
]) cases.add(c);

const category = (r) => (r.deny ? "deny" : r.ask ? "ask" : "allow");
let n = 0;
for (const tool of ["Bash", "PowerShell"]) {
  for (const c of [...cases].sort()) {
    const [script, ...args] = c.split(" ");
    const oldForm = `node "${ROOT}/${script}" ${args.join(" ")}`.trim();
    const newForm = `node "${ROOT}/hooks/run-latest.mjs" ${script} ${args.join(" ")}`.trim();
    const [a, b] = [oldForm, newForm].map((command) => ({ tool_name: tool, tool_input: { command }, cwd, session_id: "rl-guards" }));
    const [ra, rb] = [await evaluate(a), await evaluate(b)];
    assert.equal(category(rb), category(ra), `${tool}: verdict changed for\n  old: ${oldForm} -> ${category(ra)} ${ra.deny ?? ra.ask ?? ""}\n  new: ${newForm} -> ${category(rb)} ${rb.deny ?? rb.ask ?? ""}`);
    n++;
  }
}
// the sanctioned secret wrapper and the run-workspace maintenance stay allowed in the launcher form
for (const c of ["scripts/secrets/maple-secret.mjs run --env TOKEN=Some-Target -- npx wrangler pages deploy dist", "scripts/predeploy/run.mjs prune --dry-run"]) {
  const r = await evaluate({ tool_name: "Bash", tool_input: { command: `node "${ROOT}/hooks/run-latest.mjs" ${c}` }, cwd, session_id: "rl-guards" });
  assert.equal(category(r), "allow", `${c}: ${r.deny ?? r.ask}`);
}
rmSync(cwd, { recursive: true, force: true });
console.log(`all ${n} launcher-form guard verdicts match the direct form (${cases.size} distinct commands x 2 shells)`);
