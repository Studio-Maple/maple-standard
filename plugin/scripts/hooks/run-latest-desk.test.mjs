#!/usr/bin/env node
/**
 * run-latest-desk.test.mjs - MAPLE_DESK_RUN=1 (C28): the dispatcher skips every hook except the safety ones
 * (guard.mjs, guards/*, scrub-secrets.mjs); without the variable (or with another value) everything runs.
 * Fake plugin root with probe scripts, real processes. Run: node plugin/scripts/hooks/run-latest-desk.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { skippedInDeskRun } from "../../hooks/run-latest.mjs";

const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "hooks", "run-latest.mjs");
const base = mkdtempSync(join(tmpdir(), "maple-run-latest-desk-"));
const root = join(base, "root");
mkdirSync(join(root, "hooks", "guards"), { recursive: true });
mkdirSync(join(root, "scripts"), { recursive: true });
copyFileSync(LAUNCHER, join(root, "hooks", "run-latest.mjs"));
const probe = (name) => `process.stdout.write("RAN:${name}");\n`;
const files = ["hooks/guard.mjs", "hooks/guards/ledger-guard.mjs", "hooks/scrub-secrets.mjs", "hooks/tickets.mjs", "hooks/heartbeat.mjs", "hooks/proactivity.mjs", "scripts/probe.mjs"];
for (const f of files) writeFileSync(join(root, f), probe(f));
const run = (rel, env) => spawnSync(process.execPath, [join(root, "hooks", "run-latest.mjs"), rel], {
  encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: join(base, "cfg"), CLAUDE_PLUGIN_ROOT: root, MAPLE_DESK_RUN: "", ...env },
});
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  PASS  ${name}`); };
try {
  t("MAPLE_DESK_RUN=1: guard, guards/* and scrub-secrets still run", () => {
    for (const f of ["hooks/guard.mjs", "hooks/guards/ledger-guard.mjs", "hooks/scrub-secrets.mjs"]) {
      const r = run(f, { MAPLE_DESK_RUN: "1" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, `RAN:${f}`);
    }
  });
  t("MAPLE_DESK_RUN=1: tickets and the other non-safety hooks exit 0 with no output", () => {
    for (const f of ["hooks/tickets.mjs", "hooks/heartbeat.mjs", "hooks/proactivity.mjs"]) {
      const r = run(f, { MAPLE_DESK_RUN: "1" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, "");
    }
  });
  t("MAPLE_DESK_RUN=1: scripts/ helpers are not skipped", () => {
    assert.equal(run("scripts/probe.mjs", { MAPLE_DESK_RUN: "1" }).stdout, "RAN:scripts/probe.mjs");
  });
  t("unset, empty or not-1: every hook runs", () => {
    for (const v of [undefined, "", "0", "true"]) {
      const r = run("hooks/tickets.mjs", v === undefined ? {} : { MAPLE_DESK_RUN: v });
      assert.equal(r.stdout, "RAN:hooks/tickets.mjs", `value ${v}`);
    }
  });
  t("skippedInDeskRun path forms", () => {
    const e = { MAPLE_DESK_RUN: "1" };
    assert.equal(skippedInDeskRun("hooks\guard.mjs", e), false);
    assert.equal(skippedInDeskRun("./hooks/guards/x.mjs", e), false);
    assert.equal(skippedInDeskRun("hooks/jev-validate-subagent.mjs", e), true);
    assert.equal(skippedInDeskRun("hooks/tickets.mjs", {}), false);
  });
} finally { rmSync(base, { recursive: true, force: true }); }
console.log(`\nall ${n} run-latest-desk tests passed`);
