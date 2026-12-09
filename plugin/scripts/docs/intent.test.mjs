#!/usr/bin/env node
// Intent ledger resolution: desk.json, then maple.config.json docs.intentRepo[/intentFolder], then docs.* (unchanged).
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDocsConfig } from "./lib/config.mjs";
import { intentLedgerDir, intentLedgerPath } from "./lib/intent.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`); if (!ok) failed++; };
const same = (a, b) => resolve(String(a)) === resolve(String(b));
const base = mkdtempSync(join(tmpdir(), "maple-intent-"));
const noEnv = {};
const proj = (name, { desk, config } = {}) => {
  const p = join(base, name); mkdirSync(join(p, ".maplelens"), { recursive: true });
  if (desk) writeFileSync(join(p, ".maplelens", "desk.json"), JSON.stringify(desk));
  if (config) writeFileSync(join(p, "maple.config.json"), JSON.stringify(config));
  return p;
};
const ledger = (dir, text) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "tasks.md"), text); writeFileSync(join(dir, "decisions.md"), "# Decisions\n"); writeFileSync(join(dir, "log.md"), "# Log\n"); };
try {
  const repoA = join(base, "intent-a"), repoB = join(base, "intent-b");
  // 1. desk.json wins over maple.config.json
  let p = proj("desk-wins", { desk: { intentRepo: repoA, intentFolder: "x" }, config: { docs: { intentRepo: repoB, intentFolder: "y" } } });
  check("desk.json wins over docs.intentRepo", same(resolveDocsConfig(p, noEnv).tasks, join(repoA, "x", "tasks.md")));
  // 2. config intentRepo with and without intentFolder
  p = proj("cfg-folder", { config: { docs: { intentRepo: repoA, intentFolder: "app" } } });
  check("docs.intentRepo + intentFolder", same(resolveDocsConfig(p, noEnv).decisions, join(repoA, "app", "decisions.md")));
  p = proj("cfg-nofolder", { config: { docs: { intentRepo: repoA } } });
  check("docs.intentRepo without intentFolder", same(resolveDocsConfig(p, noEnv).gaps, join(repoA, "gaps.md")) && same(intentLedgerPath(p, "goals"), join(repoA, "goals.md")));
  p = proj("cfg-basename", { config: { docs: { intentRepo: repoA, tasks: "docs/backlog.md" } } });
  check("configured docs.tasks contributes its basename", same(resolveDocsConfig(p, noEnv).tasks, join(repoA, "backlog.md")));
  // 3. relative intentRepo (relative to the project root)
  p = proj("cfg-rel", { config: { docs: { intentRepo: "../intent-a", intentFolder: "rel" } } });
  check("relative docs.intentRepo resolves against the root", same(intentLedgerDir(p), join(repoA, "rel")) && same(resolveDocsConfig(p, noEnv).log, join(repoA, "rel", "log.md")));
  // 4. no intent config: unchanged
  p = proj("none", { config: { docs: { tasks: "docs/t.md" } } });
  const none = resolveDocsConfig(p, noEnv);
  check("no intent config: docs.* path kept", same(none.tasks, join(p, "docs", "t.md")) && same(none.decisions, join(p, "docs", "decisions.md")) && intentLedgerDir(p) === null);
  p = proj("bare");
  check("no config at all: defaults", same(resolveDocsConfig(p, noEnv).log, join(p, "docs", "log.md")));
  // test-only env override still wins
  p = proj("env", { config: { docs: { intentRepo: repoA } } });
  check("env override beats the intent repo", same(resolveDocsConfig(p, { NEXT_TASK_ID_TASKS_FILE: join(base, "fx.md") }).tasks, join(base, "fx.md")));

  // 5. the allocator writes to the intent folder
  const repoC = join(base, "intent-c"); ledger(join(repoC, "app"), "# Tasks\n\n## Inbox\n\n- [ ] **#T5 — Seed.** body\n");
  p = proj("alloc", { config: { docs: { intentRepo: repoC, intentFolder: "app" } } });
  mkdirSync(join(p, "docs"), { recursive: true }); writeFileSync(join(p, "docs", "tasks.md"), "# Tasks\n\n## Inbox\n");
  const env = { ...process.env, MAPLE_ID_SHARED: "0", MAPLE_ID_STORE_DIR: join(base, "ids") };
  const script = join(HERE, "next-task-id.mjs");
  let r = spawnSync(process.execPath, [script, "--root", p, "--add", "--section", "Inbox", "--title", "Allocated", "--body", "b"], { encoding: "utf8", env });
  check("allocator adds a task to the intent ledger", r.status === 0 && /#T6 — Allocated/.test(readFileSync(join(repoC, "app", "tasks.md"), "utf8")) && !/Allocated/.test(readFileSync(join(p, "docs", "tasks.md"), "utf8")), r.stderr.trim());
  r = spawnSync(process.execPath, [script, "--root", p, "--add", "--decision", "--title", "Settled", "--body", "b"], { encoding: "utf8", env });
  check("allocator adds a decision to the intent ledger", r.status === 0 && /## D\d+ \| .* \| Settled/.test(readFileSync(join(repoC, "app", "decisions.md"), "utf8")), r.stderr.trim());
  // task.mjs follows the same resolution
  r = spawnSync(process.execPath, [join(HERE, "task.mjs"), "--root", p, "list"], { encoding: "utf8", env });
  check("task.mjs lists the intent ledger", r.status === 0 && /#T6/.test(r.stdout) && /#T5/.test(r.stdout), r.stderr.trim());
} finally { rmSync(base, { recursive: true, force: true }); }
if (failed) { console.error(`${failed} assertion(s) FAILED`); process.exit(1); }
console.log("intent: all assertions passed.");
