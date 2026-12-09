#!/usr/bin/env node
// Boot resume contract (docs/boot-resume.md, D097): bridge start decisions (never a second instance), the boot marker,
// boot-check state transitions, and the installer's strict arguments. No real bridge is ever started, no real task registered.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildScript } from "../boot/install-boot-task.mjs";
import { check } from "../boot/boot-check.mjs";
import { run } from "../boot/boot-resume.mjs";
import { TASK_NAME } from "../boot/lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOOT = join(HERE, "..", "boot");
const tmp = mkdtempSync(join(tmpdir(), "boot-"));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const node = (file, args = [], env = {}) => spawnSync(process.execPath, [join(BOOT, file), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
let seq = 0;
const folder = (bridges) => {
  const dir = join(tmp, `d${++seq}`);
  mkdirSync(dir, { recursive: true });
  const files = bridges.map((b, i) => { const p = join(tmp, `b${seq}_${i}`, "start.cmd"); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, "@echo off\n"); return { name: b.name, startCmd: p, running: b.running }; });
  writeFileSync(join(dir, "boot.json"), JSON.stringify({ bridges: files.map(({ name, startCmd }) => ({ name, startCmd })) }));
  return { dir, files };
};
const NOW = new Date("2026-12-09T08:00:00Z");
const state = (dir) => JSON.parse(readFileSync(join(dir, "boot-state.json"), "utf8"));

try {
  t("boot-resume starts only the bridges with no claude process in their folder; never a second instance; writes the marker {bootAt, notified:false}", () => {
    const { dir, files } = folder([{ name: "one", running: true }, { name: "two" }]);
    const launched = [];
    const r = run({ dir }, { now: () => NOW, launch: (c) => launched.push(c), processCheck: (f) => (f === dirname(files[0].startCmd) ? { ok: true, detail: "pid 1" } : { ok: false, detail: "none" }) });
    assert.deepEqual(r.actions.map((a) => [a.name, a.action]), [["one", "skip-running"], ["two", "start"]]);
    assert.deepEqual(launched, [files[1].startCmd]);
    assert.deepEqual(state(dir), { bootAt: NOW.toISOString(), notified: false });
  });

  t("boot-resume: the same bridge listed twice starts once; a missing start script or an entry without startCmd is skipped, not fatal", () => {
    const { dir, files } = folder([{ name: "a" }]);
    writeFileSync(join(dir, "boot.json"), JSON.stringify({ bridges: [{ name: "a", startCmd: files[0].startCmd }, { name: "a2", startCmd: files[0].startCmd }, { name: "gone", startCmd: join(tmp, "nope", "start.cmd") }, { name: "bad" }] }));
    const launched = [];
    const r = run({ dir }, { now: () => NOW, launch: (c) => launched.push(c), processCheck: () => ({ ok: false, detail: "" }) });
    assert.equal(launched.length, 1);
    assert.deepEqual(r.actions.map((a) => a.action), ["start", "skip-running", "skip-missing", "skip-invalid"]);
  });

  t("boot-resume: a second run in the same boot burst keeps the marker (no repeat notice); a later boot writes a fresh one; dry-run starts and writes nothing", () => {
    const { dir } = folder([{ name: "a" }]);
    const deps = (now, launched) => ({ now: () => now, launch: (c) => launched.push(c), processCheck: () => ({ ok: false, detail: "" }) });
    run({ dir }, deps(NOW, []));
    const l2 = [];
    const again = run({ dir }, deps(new Date(NOW.getTime() + 60000), l2));
    assert.equal(again.marker, null);
    assert.equal(state(dir).bootAt, NOW.toISOString());
    writeFileSync(join(dir, "boot-state.json"), JSON.stringify({ bootAt: NOW.toISOString(), notified: true }));
    const later = new Date(NOW.getTime() + 3 * 3600000);
    run({ dir }, deps(later, []));
    assert.deepEqual(state(dir), { bootAt: later.toISOString(), notified: false });
    const dry = folder([{ name: "a" }]);
    const l3 = [];
    const r = run({ dir: dry.dir, "dry-run": true }, deps(NOW, l3));
    assert.deepEqual(l3, []);
    assert.equal(r.actions[0].action, "start");
    assert.equal(existsSync(join(dry.dir, "boot-state.json")), false);
  });

  t("boot-resume: no boot.json is fine (marker still written, nothing started)", () => {
    const dir = join(tmp, "empty");
    mkdirSync(dir);
    const r = run({ dir }, { now: () => NOW, launch: () => assert.fail("nothing to start"), processCheck: () => ({ ok: false, detail: "" }) });
    assert.deepEqual(r.actions, []);
    assert.equal(state(dir).notified, false);
  });

  t("boot-check: NOTIFY <bootAt> exactly once per marker, then OK; no marker or already notified is OK; a repeat never re-notifies", () => {
    const dir = join(tmp, "chk");
    mkdirSync(dir);
    assert.deepEqual(check({ dir }), { line: "OK", code: 0 });
    writeFileSync(join(dir, "boot-state.json"), JSON.stringify({ bootAt: "2026-12-09T08:00:00.000Z", notified: false }));
    assert.deepEqual(check({ dir }), { line: "NOTIFY 2026-12-09T08:00:00.000Z", code: 0 });
    assert.deepEqual(state(dir), { bootAt: "2026-12-09T08:00:00.000Z", notified: true });
    assert.deepEqual(check({ dir }), { line: "OK", code: 0 });
    writeFileSync(join(dir, "boot-state.json"), "garbage");
    assert.equal(check({ dir }).line, "OK");
  });

  t("boot-check as a process: prints NOTIFY then OK; --dir and MAPLE_BOOT_DIR both work; bad flag exits 2, --help exits 0", () => {
    const dir = join(tmp, "proc");
    mkdirSync(dir);
    writeFileSync(join(dir, "boot-state.json"), JSON.stringify({ bootAt: "2026-12-09T08:00:00.000Z", notified: false }));
    assert.equal(node("boot-check.mjs", ["--dir", dir]).stdout.trim(), "NOTIFY 2026-12-09T08:00:00.000Z");
    assert.equal(node("boot-check.mjs", [], { MAPLE_BOOT_DIR: dir }).stdout.trim(), "OK");
    assert.equal(node("boot-check.mjs", ["--bogus"]).status, 2);
    assert.equal(node("boot-check.mjs", ["extra"]).status, 2);
    assert.equal(node("boot-check.mjs", ["--dir"]).status, 2);
    assert.equal(node("boot-check.mjs", ["--help"]).status, 0);
  });

  t("boot-resume as a process: --dry-run prints the plan and writes nothing; unknown flag exits 2; --help exits 0", () => {
    const { dir } = folder([{ name: "a" }]);
    const r = node("boot-resume.mjs", ["--dry-run", "--dir", dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[dry-run\]/);
    assert.match(r.stdout, /would write boot marker/);
    assert.equal(existsSync(join(dir, "boot-state.json")), false);
    assert.equal(node("boot-resume.mjs", ["--nope"]).status, 2);
    assert.equal(node("boot-resume.mjs", ["--help"]).status, 0);
  });

  t("installer: strict args (--help exits 0, unknown flag exits 2), --dry-run prints the logon task call and runs nothing, --uninstall deletes the task", () => {
    assert.equal(node("install-boot-task.mjs", ["--help"]).status, 0);
    const bad = node("install-boot-task.mjs", ["--frobnicate"]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /unknown argument/);
    assert.equal(node("install-boot-task.mjs", ["positional"]).status, 2);
    const dry = node("install-boot-task.mjs", ["--dry-run"]);
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /New-ScheduledTaskTrigger -AtLogOn/);
    assert.match(dry.stdout, /boot-resume.mjs/);
    assert.match(dry.stdout, new RegExp(`Register-ScheduledTask -TaskName ${TASK_NAME} `));
    const un = node("install-boot-task.mjs", ["--uninstall", "--dry-run"]);
    assert.match(un.stdout, new RegExp(`Unregister-ScheduledTask -TaskName ${TASK_NAME}`));
    assert.match(buildScript(true), /^Unregister-ScheduledTask/);
    assert.match(buildScript(false, "C:/it's/x.mjs", "C:/n/node.exe"), /it''s/, "single quotes are escaped for PowerShell");
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${n} boot checks passed`);
