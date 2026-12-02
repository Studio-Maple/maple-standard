#!/usr/bin/env node
// claimed-green-ledger: the predeploy gate records its own run when the project opted in. Plain node.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordGateRun } from "./claimed-green-ledger.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...a], { encoding: "utf8" });
function repo(cfg) {
  const root = mkdtempSync(join(tmpdir(), "cgl-"));
  git(root, "init", "-q");
  writeFileSync(join(root, "maple.config.json"), JSON.stringify({ project: { name: "x", slug: "x" }, ...cfg }));
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "i");
  return { root, head: git(root, "rev-parse", "HEAD").stdout.trim() };
}
const LEDGER = (root) => join(root, ".maple", "gate-runs.jsonl");
const rows = (root) => readFileSync(LEDGER(root), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const OPT = { claimedGreen: { mode: "warn", gates: ["ci:local", "predeploy"] } };

t("opted in: appends {gate, head, exit, ts, logPath, cwd} to the default ledger", () => {
  const { root, head } = repo(OPT);
  const row = recordGateRun(["--root", root], 1);
  const [r] = rows(root);
  assert.deepEqual(Object.keys(r).sort(), ["cwd", "exit", "gate", "head", "logPath", "ts"]);
  assert.equal(r.gate, "predeploy"); assert.equal(r.head, head); assert.equal(r.exit, 1); assert.ok(!Number.isNaN(Date.parse(r.ts)));
  assert.deepEqual(row, r);
  recordGateRun(["--root", root], 0);
  assert.equal(rows(root).length, 2, "appends, never rewrites");
  rmSync(root, { recursive: true, force: true });
});

t("custom ledger path is honoured", () => {
  const { root } = repo({ claimedGreen: { ...OPT.claimedGreen, ledger: "ops/runs.jsonl" } });
  recordGateRun(["--root", root], 0);
  assert.ok(existsSync(join(root, "ops", "runs.jsonl"))); assert.equal(existsSync(LEDGER(root)), false);
  rmSync(root, { recursive: true, force: true });
});

t("inert: no claimedGreen, predeploy not in gates, no config", () => {
  const a = repo({}); assert.equal(recordGateRun(["--root", a.root], 0), null); assert.equal(existsSync(LEDGER(a.root)), false);
  const b = repo({ claimedGreen: { mode: "warn", gates: ["ci:local"] } }); assert.equal(recordGateRun(["--root", b.root], 0), null); assert.equal(existsSync(LEDGER(b.root)), false);
  const c = mkdtempSync(join(tmpdir(), "cgl-none-")); assert.equal(recordGateRun([], 0, { cwd: c }), null);
  for (const d of [a, b]) rmSync(d.root, { recursive: true, force: true });
  rmSync(c, { recursive: true, force: true });
});

t("not a full gate run: subcommands, --list, --live, --check, --allow-dirty are not recorded", () => {
  const { root } = repo(OPT);
  for (const argv of [["prune"], ["doctor"], ["preflight"], ["--list"], ["--live"], ["--check", "x"], ["--allow-dirty"]]) assert.equal(recordGateRun([...argv, "--root", root], 0), null, argv.join(" "));
  assert.equal(existsSync(LEDGER(root)), false);
  rmSync(root, { recursive: true, force: true });
});

t("a ledger write error is logged and ignored (never throws)", () => {
  const { root } = repo({ claimedGreen: { ...OPT.claimedGreen, ledger: "blocker/x.jsonl" } });
  writeFileSync(join(root, "blocker"), "a file where a directory is needed");
  assert.equal(recordGateRun(["--root", root], 0), null);
  rmSync(root, { recursive: true, force: true });
});

console.log(`\n${n} claimed-green-ledger tests passed`);
