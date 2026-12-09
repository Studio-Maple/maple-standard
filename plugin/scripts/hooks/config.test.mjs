#!/usr/bin/env node
// Config contract for the D065 guards: supabase.devProjectRefs/prodProjectRefs, hooks.bashGuard.cleanGuardEnabled,
// an explicitly empty predeploy.deployGuard.patterns is an error, and pi-run computes the MAIN root so a run
// from inside a linked worktree never nests. Plain node, non-zero on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const mod = (...p) => import(pathToFileURL(join(HERE, "..", ...p)).href);
const { validateConfig } = await mod("validate-config.mjs");
const { validatePredeploy } = await mod("predeploy", "config.mjs");
const { mainRootOf } = await mod("jev", "pi-run.mjs");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const base = { project: { name: "t", slug: "t" } };

await t("supabase refs validate", () => {
  assert.deepEqual(validateConfig({ ...base, supabase: { devProjectRefs: ["abc"], prodProjectRefs: ["def"] } }), []);
  assert.deepEqual(validateConfig({ ...base, supabase: { devProjectRefs: [] } }), []);
  assert.match(validateConfig({ ...base, supabase: { devProjectRefs: "abc" } }).join("\n"), /devProjectRefs/);
  assert.match(validateConfig({ ...base, supabase: { devProjectRefs: [""] } }).join("\n"), /non-empty/);
  assert.deepEqual(validateConfig({ ...base, officeci: { url: "http://host.example.com:8080" } }), []);
  assert.match(validateConfig({ ...base, officeci: { url: "ftp://x" } }).join("\n"), /officeci\.url/);
  assert.match(validateConfig({ ...base, officeci: { url: "http://x", token: "t" } }).join("\n"), /officeci/);
  assert.match(validateConfig({ ...base, supabase: { devProjectRefs: ["a"], prodProjectRefs: ["a"] } }).join("\n"), /both a dev and a prod/);
  assert.match(validateConfig({ ...base, supabase: { stagingRefs: [] } }).join("\n"), /stagingRefs/);
});

await t("hooks.bashGuard.cleanGuardEnabled is a known boolean", () => {
  assert.deepEqual(validateConfig({ ...base, hooks: { bashGuard: { cleanGuardEnabled: false } } }), []);
  assert.match(validateConfig({ ...base, hooks: { bashGuard: { cleanGuardEnabled: "no" } } }).join("\n"), /cleanGuardEnabled/);
});

await t("hooks.bashGuard.linkGuardEnabled is a known boolean", () => {
  assert.deepEqual(validateConfig({ ...base, hooks: { bashGuard: { linkGuardEnabled: false } } }), []);
  assert.match(validateConfig({ ...base, hooks: { bashGuard: { linkGuardEnabled: "no" } } }).join("\n"), /linkGuardEnabled/);
});

await t("an explicitly empty deployGuard.patterns is an error; omitted or non-empty is fine", () => {
  const cfg = (g) => ({ predeploy: { checks: [{ id: "a", command: "node -e 0" }], ...(g === undefined ? {} : { deployGuard: g }) } });
  assert.match(validatePredeploy(cfg({ patterns: [] })).join("\n"), /explicitly empty/);
  assert.equal(validatePredeploy(cfg(undefined)).filter((e) => /patterns/.test(e)).length, 0);
  assert.equal(validatePredeploy(cfg({})).filter((e) => /patterns/.test(e)).length, 0);
  assert.equal(validatePredeploy(cfg({ patterns: [{ id: "x", regex: "deploy\\.sh" }] })).filter((e) => /patterns/.test(e)).length, 0);
});

await t("pi-run: the worktree root is the MAIN checkout even when started inside a linked worktree", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pirun-")));
  try {
    const git = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i");
    mkdirSync(join(root, ".worktrees"));
    git("worktree", "add", "-q", ".worktrees/w1", "-b", "agent/w1");
    const norm = (p) => p.replace(/\\/g, "/").toLowerCase();
    assert.equal(norm(await mainRootOf(root)), norm(root));
    assert.equal(norm(await mainRootOf(join(root, ".worktrees", "w1"))), norm(root));
    assert.equal(norm(await mainRootOf(tmpdir())), norm(tmpdir()), "outside a repo it falls back to the given root");
    git("worktree", "remove", "--force", ".worktrees/w1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await t("security block validates; always-enforce controls are not configurable (D082)", () => {
  const soon = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  assert.deepEqual(validateConfig({ ...base, security: { mode: "warn", enforceAfter: soon, controls: { packageAdd: { minWeeklyDownloads: 1000 }, necessity: "off" } } }), []);
  assert.match(validateConfig({ ...base, security: { mode: "loud" } }).join("\n"), /security\.mode/);
  assert.match(validateConfig({ ...base, security: { enforceAfter: "2099-01-01" } }).join("\n"), /30 days/);
  assert.match(validateConfig({ ...base, security: { enforceAfter: "soon" } }).join("\n"), /YYYY-MM-DD/);
  assert.match(validateConfig({ ...base, security: { controls: { credentialStore: "off" } } }).join("\n"), /always enforced/);
  assert.match(validateConfig({ ...base, security: { controls: { nope: "warn" } } }).join("\n"), /unknown control/);
  assert.match(validateConfig({ ...base, security: { extra: 1 } }).join("\n"), /security\.extra/);
});

await t("security-mode: warn by default, enforceAfter flips, per-control overrides, always-enforce", async () => {
  const { controlMode } = await import(pathToFileURL(join(HERE, "..", "..", "hooks", "guards", "security-mode.mjs")).href);
  const now = "2026-11-20T12:00:00Z";
  assert.equal(controlMode({}, "packageAdd", now), "warn");
  assert.equal(controlMode({ security: { mode: "enforce" } }, "packageAdd", now), "enforce");
  assert.equal(controlMode({ security: { enforceAfter: "2026-11-20" } }, "packageAdd", now), "enforce");
  assert.equal(controlMode({ security: { enforceAfter: "2026-11-21" } }, "packageAdd", now), "warn");
  assert.equal(controlMode({ security: { mode: "enforce", controls: { necessity: "warn" } } }, "necessity", now), "warn");
  assert.equal(controlMode({ security: { enforceAfter: "2026-01-01", controls: { necessity: { mode: "warn" } } } }, "necessity", now), "warn");
  assert.equal(controlMode({ security: { controls: { secretWrite: "off" } } }, "secretWrite", now), "off");
  assert.equal(controlMode({ security: { mode: "warn" } }, "credentialStore", now), "enforce");
  assert.equal(controlMode(null, "secretShell", now), "enforce");
});

await t("claimedGreen block validates: mode and gates required, ledger/events optional strings, no unknown keys", () => {
  const ok = { mode: "warn", gates: ["ci:local", "predeploy"] };
  assert.deepEqual(validateConfig({ ...base, claimedGreen: ok }), []);
  assert.deepEqual(validateConfig({ ...base, claimedGreen: { ...ok, mode: "block", ledger: ".maple/g.jsonl", events: ".maple/e.jsonl" } }), []);
  const bad = (cg) => validateConfig({ ...base, claimedGreen: cg }).join("\n");
  assert.match(bad({ gates: ["x"] }), /claimedGreen\.mode/);
  assert.match(bad({ mode: "warn" }), /claimedGreen\.gates/);
  assert.match(bad({ mode: "loud", gates: ["x"] }), /claimedGreen\.mode/);
  assert.match(bad({ mode: "warn", gates: "x" }), /claimedGreen\.gates/);
  assert.match(bad({ mode: "warn", gates: [""] }), /claimedGreen\.gates/);
  assert.match(bad({ ...ok, ledger: 5 }), /claimedGreen\.ledger/);
  assert.match(bad({ ...ok, events: "" }), /claimedGreen\.events/);
  assert.ok(bad({ ...ok, extra: 1 }).length > 0);
  assert.ok(validateConfig({ ...base, claimedGreen: "yes" }).length > 0);
  const schema = JSON.parse(readFileSync(join(HERE, "..", "..", "schema", "maple.config.schema.json"), "utf8")).properties.claimedGreen;
  assert.deepEqual(schema.required, ["mode", "gates"]);
  assert.deepEqual(schema.properties.mode.enum, ["warn", "block"]);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["events", "gates", "ledger", "mode"]);
});

await t("proactivity block validates: mode required, reminders/events strings, board needs url, no unknown keys", () => {
  assert.deepEqual(validateConfig({ ...base, proactivity: { mode: "warn" } }), []);
  assert.deepEqual(validateConfig({ ...base, proactivity: { mode: "block", reminders: ".maple/r.jsonl", events: ".maple/e.jsonl", board: { url: "https://x.test", tokenCredential: "t" } } }), []);
  const bad = (p) => validateConfig({ ...base, proactivity: p }).join(String.fromCharCode(10));
  assert.match(bad({}), /proactivity.mode/);
  assert.match(bad({ mode: "loud" }), /proactivity.mode/);
  assert.match(bad({ mode: "warn", reminders: "" }), /proactivity.reminders/);
  assert.match(bad({ mode: "warn", events: 3 }), /proactivity.events/);
  assert.match(bad({ mode: "warn", board: {} }), /proactivity.board.url/);
  assert.match(bad({ mode: "warn", board: { url: "https://x.test", extra: 1 } }), /proactivity.board/);
  assert.ok(bad({ mode: "warn", extra: 1 }).length > 0);
  assert.ok(validateConfig({ ...base, proactivity: "yes" }).length > 0);
  const schema = JSON.parse(readFileSync(join(HERE, "..", "..", "schema", "maple.config.schema.json"), "utf8")).properties.proactivity;
  assert.deepEqual(schema.required, ["mode"]);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["board", "events", "mode", "reminders"]);
});

await t("maplework block validates: tickets mode enum, writeTokenRef string, no unknown keys", () => {
  assert.deepEqual(validateConfig({ ...base, maplework: { tickets: "block", writeTokenRef: "Some-Target" } }), []);
  assert.deepEqual(validateConfig({ ...base, maplework: {} }), []);
  const bad = (m) => validateConfig({ ...base, maplework: m }).join(String.fromCharCode(10));
  assert.deepEqual(validateConfig({ ...base, maplework: { pmSession: "pm-app" } }), []);
  assert.match(bad({ pmSession: "" }), /maplework.pmSession/);
  assert.match(bad({ tickets: "strict" }), /maplework.tickets/);
  assert.match(bad({ writeTokenRef: "" }), /maplework.writeTokenRef/);
  assert.deepEqual(validateConfig({ ...base, maplework: { heartbeatMinutes: 30 } }), []);
  for (const v of [0, -5, 1.5, "50"]) assert.match(bad({ heartbeatMinutes: v }), /maplework.heartbeatMinutes/);
  assert.ok(bad({ extra: 1 }).length > 0);
  assert.ok(validateConfig({ ...base, maplework: "x" }).length > 0);
  const schema = JSON.parse(readFileSync(join(HERE, "..", "..", "schema", "maple.config.schema.json"), "utf8")).properties.maplework;
  assert.deepEqual(Object.keys(schema.properties).sort(), ["heartbeatMinutes", "pmSession", "tickets", "writeTokenRef"]);
});

await t("heartbeat block validates: https url (http only localhost), credential required, roles non-empty, no unknown keys", () => {
  const ok = { url: "https://m.test/beat", credential: "HB" };
  assert.deepEqual(validateConfig({ ...base, heartbeat: ok }), []);
  assert.deepEqual(validateConfig({ ...base, heartbeat: { ...ok, url: "http://localhost:3000/b", roles: ["pm", "lead"], minIntervalSec: 240, events: ".maple/e.jsonl" } }), []);
  const bad = (h) => validateConfig({ ...base, heartbeat: h }).join(String.fromCharCode(10));
  assert.match(bad({ credential: "HB" }), /heartbeat.url/);
  assert.match(bad({ ...ok, url: "http://m.test/b" }), /heartbeat.url/);
  assert.match(bad({ ...ok, url: "ftp://m.test" }), /heartbeat.url/);
  assert.match(bad({ url: ok.url }), /heartbeat.credential/);
  assert.match(bad({ ...ok, roles: [] }), /heartbeat.roles/);
  assert.match(bad({ ...ok, roles: [1] }), /heartbeat.roles/);
  assert.match(bad({ ...ok, minIntervalSec: 0 }), /heartbeat.minIntervalSec/);
  assert.match(bad({ ...ok, events: "" }), /heartbeat.events/);
  assert.ok(bad({ ...ok, extra: 1 }).length > 0);
  assert.ok(validateConfig({ ...base, heartbeat: "yes" }).length > 0);
  const schema = JSON.parse(readFileSync(join(HERE, "..", "..", "schema", "maple.config.schema.json"), "utf8")).properties.heartbeat;
  assert.deepEqual(schema.required, ["url", "credential"]);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["credential", "events", "minIntervalSec", "roles", "url"]);
  const re = new RegExp(schema.properties.url.pattern);
  assert.ok(re.test("https://m.test/b") && re.test("http://localhost:3000/b") && !re.test("http://m.test/b"));
});

console.log(`\n${n} config checks passed`);
