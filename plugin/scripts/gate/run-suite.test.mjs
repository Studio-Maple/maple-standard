#!/usr/bin/env node
/**
 * run-suite.test.mjs - the per-file timeout of run-suite.mjs (C06). A fixture suite of three files: one passes,
 * one hangs (never-resolving promise + live timer + a child process that sleeps), one passes. The hung file must
 * fail BY NAME inside the timeout, its child must be killed, the file after it must still run, the suite must
 * exit non-zero, and the total time must be bounded.
 * Run: node plugin/scripts/gate/run-suite.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_INTEGRATION_TIMEOUT_MS, DEFAULT_UNIT_TIMEOUT_MS, fileTimeoutMs } from "./run-suite.mjs";

const SUITE = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "run-suite.mjs")).href;
const dir = mkdtempSync(join(tmpdir(), "maple-run-suite-"));
const q = (p) => JSON.stringify(p.split("\\").join("/"));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  PASS  ${name}`); };

try {
  t("timeout defaults and the env override", () => {
    assert.equal(fileTimeoutMs("a.test.mjs", {}), DEFAULT_UNIT_TIMEOUT_MS);
    assert.equal(fileTimeoutMs("a.integration.test.mjs", {}), DEFAULT_INTEGRATION_TIMEOUT_MS);
    assert.equal(fileTimeoutMs("a.test.mjs", { MAPLE_TEST_FILE_TIMEOUT_MS: "1500" }), 1500);
    assert.equal(fileTimeoutMs("a.test.mjs", { MAPLE_TEST_FILE_TIMEOUT_MS: "nope" }), DEFAULT_UNIT_TIMEOUT_MS);
  });

  t("a hung file fails by name, its child is killed, the next file runs, time is bounded", () => {
    const pidFile = join(dir, "child.pid");
    const marker = join(dir, "after.ran");
    writeFileSync(join(dir, "a-ok.test.mjs"), "process.exit(0);\n");
    writeFileSync(join(dir, "b-hang.test.mjs"), `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(${q(pidFile)}, String(child.pid));
setInterval(() => {}, 1000);
await new Promise(() => {});
`);
    writeFileSync(join(dir, "c-after.test.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(${q(marker)}, "ran");\n`);

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(SUITE)}).then((m) => process.exit(m.runSuite({ dir: ${JSON.stringify(dir)}, label: "fixture", argv: [] })))`], {
      encoding: "utf8", timeout: 60_000, env: { ...process.env, MAPLE_TEST_FILE_TIMEOUT_MS: "3000" },
    });
    const elapsed = Date.now() - t0;
    const out = `${r.stdout}\n${r.stderr}`;
    assert.notEqual(r.status, 0, "suite must exit non-zero");
    assert.match(out, /TIMEOUT: .*b-hang\.test\.mjs/, `names the hung file:\n${out}`);
    assert.match(out, /1\/3 fixture unit test file\(s\) FAILED:\s+\S*b-hang\.test\.mjs \(timed out after 3000 ms\)/, `summary lists it by name:\n${out}`);
    assert.ok(!/a-ok\.test\.mjs \(/.test(out) && !/c-after\.test\.mjs \(/.test(out), "only the hung file fails");
    assert.ok(existsSync(marker) && readFileSync(marker, "utf8") === "ran", "the file after the hung one still ran");
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(pid > 0);
    assert.equal(alive(pid), false, `the hung file's child (pid ${pid}) must be gone`);
    assert.ok(elapsed < 30_000, `bounded: took ${elapsed} ms`);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\nall ${n} run-suite tests passed`);
