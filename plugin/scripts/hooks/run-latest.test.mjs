#!/usr/bin/env node
/**
 * run-latest.test.mjs — contract of plugin/hooks/run-latest.mjs (live plugin updates): the launcher runs the
 * requested script from the NEWEST installed copy (installed_plugins.json under CLAUDE_CONFIG_DIR), falls back
 * to its own root, and is transparent for stdin / stdout / stderr / exit code. Fake caches, real processes.
 * Run: node plugin/scripts/hooks/run-latest.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = join(HERE, "..", "..", "hooks", "run-latest.mjs");
const base = mkdtempSync(join(tmpdir(), "maple-run-latest-"));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log(`  PASS  ${name}`); };

/** Fake cache: <cfg>/plugins/cache/maple-standard/maple-standard/<ver>/{hooks/run-latest.mjs, hooks/<scripts>}. */
function world(tag, versions, scriptFor) {
  const cfg = join(base, tag, "cfg");
  const cacheDir = join(cfg, "plugins", "cache", "maple-standard", "maple-standard");
  const roots = {};
  for (const v of versions) {
    const root = join(cacheDir, v);
    mkdirSync(join(root, "hooks"), { recursive: true });
    copyFileSync(LAUNCHER, join(root, "hooks", "run-latest.mjs"));
    const body = scriptFor(v);
    if (body !== null) writeFileSync(join(root, "hooks", "probe.mjs"), body);
    roots[v] = root;
  }
  const install = (v) => ({ scope: "user", installPath: roots[v], version: v });
  const writeJson = (obj) => { mkdirSync(join(cfg, "plugins"), { recursive: true }); writeFileSync(join(cfg, "plugins", "installed_plugins.json"), typeof obj === "string" ? obj : JSON.stringify(obj)); };
  return { cfg, roots, install, writeJson };
}
const probe = (v) => `import { readFileSync } from "node:fs";
const input = readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ v: "${v}", root: process.env.CLAUDE_PLUGIN_ROOT, argv: process.argv.slice(2), input }));
process.exitCode = Number(process.env.PROBE_EXIT ?? 0);
if (process.env.PROBE_DENY) { process.stderr.write("BLOCKED: nope"); process.exitCode = 2; }
`;
const launch = (w, from, args, { input = "", env = {} } = {}) =>
  spawnSync(process.execPath, [join(w.roots[from], "hooks", "run-latest.mjs"), ...args], { input, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: w.cfg, CLAUDE_PLUGIN_ROOT: w.roots[from], ...env } });
const out = (r) => JSON.parse(r.stdout);

await t("picks the newest installPath (semver, not lexical) and sets CLAUDE_PLUGIN_ROOT to it", () => {
  const w = world("newest", ["0.9.0", "0.10.0"], probe);
  w.writeJson({ version: 2, plugins: { "maple-standard@maple-standard": [w.install("0.9.0"), w.install("0.10.0")], "other@x": [{ installPath: "/nope", version: "99.0.0" }] } });
  const r = launch(w, "0.9.0", ["hooks/probe.mjs", "--flag", "x y"]);
  assert.equal(r.status, 0, r.stderr);
  const o = out(r);
  assert.equal(o.v, "0.10.0");
  assert.equal(o.root, w.roots["0.10.0"]);
  assert.deepEqual(o.argv, ["--flag", "x y"]);
});

await t("falls back to its own root: json missing, corrupt, wrong shape, installPath gone", () => {
  const w = world("fallback", ["0.1.0", "0.2.0"], probe);
  const own = (r) => { assert.equal(r.status, 0, r.stderr); assert.equal(out(r).v, "0.1.0"); assert.equal(out(r).root, w.roots["0.1.0"]); };
  own(launch(w, "0.1.0", ["hooks/probe.mjs"])); // no installed_plugins.json
  w.writeJson("{ not json"); own(launch(w, "0.1.0", ["hooks/probe.mjs"]));
  w.writeJson({ plugins: { "maple-standard@maple-standard": "nope" } }); own(launch(w, "0.1.0", ["hooks/probe.mjs"]));
  w.writeJson({ plugins: { "maple-standard@maple-standard": [{ installPath: join(base, "gone"), version: "9.9.9" }] } }); own(launch(w, "0.1.0", ["hooks/probe.mjs"]));
});

await t("falls back when the target is missing in the newest copy", () => {
  const w = world("notarget", ["0.1.0", "0.2.0"], (v) => (v === "0.1.0" ? probe(v) : null));
  w.writeJson({ plugins: { "maple-standard@maple-standard": [w.install("0.2.0")] } });
  const r = launch(w, "0.1.0", ["hooks/probe.mjs"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(out(r).v, "0.1.0");
});

await t("a newest copy that fails to load falls back to the own copy with one stderr line", () => {
  const w = world("broken", ["0.1.0", "0.2.0"], (v) => (v === "0.1.0" ? probe(v) : "this is ( not javascript"));
  w.writeJson({ plugins: { "maple-standard@maple-standard": [w.install("0.2.0")] } });
  const r = launch(w, "0.1.0", ["hooks/probe.mjs"], { input: "in" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(out(r).v, "0.1.0");
  assert.equal(out(r).input, "in");
  assert.equal(r.stderr.trim().split("\n").length, 1);
  assert.match(r.stderr, /falling back/);
});

await t("a copy outside the versioned cache (dev checkout) is never redirected", () => {
  const w = world("dev", ["0.1.0", "0.2.0"], probe);
  const dev = join(base, "dev", "checkout");
  mkdirSync(join(dev, "hooks"), { recursive: true });
  copyFileSync(LAUNCHER, join(dev, "hooks", "run-latest.mjs"));
  writeFileSync(join(dev, "hooks", "probe.mjs"), probe("dev"));
  w.writeJson({ plugins: { "maple-standard@maple-standard": [w.install("0.2.0")] } });
  const r = spawnSync(process.execPath, [join(dev, "hooks", "run-latest.mjs"), "hooks/probe.mjs"], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: w.cfg } });
  assert.equal(out(r).v, "dev");
});

await t("stdin, stdout and exit code pass through; a deny verdict (exit 2 + stderr) is preserved", () => {
  const w = world("pass", ["0.1.0", "0.2.0"], probe);
  w.writeJson({ plugins: { "maple-standard@maple-standard": [w.install("0.2.0")] } });
  let r = launch(w, "0.1.0", ["hooks/probe.mjs"], { input: '{"tool_name":"Bash"}', env: { PROBE_EXIT: "7" } });
  assert.equal(r.status, 7);
  assert.equal(out(r).input, '{"tool_name":"Bash"}');
  r = launch(w, "0.1.0", ["hooks/probe.mjs"], { env: { PROBE_DENY: "1" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /BLOCKED: nope/);
});

await t("the real guard.mjs through the launcher still denies (exit 2) and allows (exit 0)", () => {
  const root = join(HERE, "..", "..");
  const run = (command) => spawnSync(process.execPath, [LAUNCHER, "hooks/guard.mjs"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: tmpdir() }), encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: join(base, "none"), CLAUDE_PLUGIN_ROOT: root } });
  assert.equal(run("cat .env.local").status, 2);
  assert.equal(run("ls").status, 0);
});

await t("missing target and missing argument fail loudly, not silently", () => {
  const w = world("missing", ["0.1.0"], probe);
  assert.equal(launch(w, "0.1.0", ["hooks/nope.mjs"]).status, 2);
  assert.equal(launch(w, "0.1.0", []).status, 2);
});

await t("latency: launcher overhead vs running the script directly (interleaved pairs, median of paired differences)", async () => {
  const w = world("lat", ["0.1.0", "0.2.0"], probe);
  w.writeJson({ plugins: { "maple-standard@maple-standard": [w.install("0.2.0")] } });
  const direct = () => spawnSync(process.execPath, [join(w.roots["0.2.0"], "hooks", "probe.mjs")], { input: "x", env: process.env });
  const via = () => launch(w, "0.1.0", ["hooks/probe.mjs"], { input: "x" });
  const time = (f) => { const s = process.hrtime.bigint(); f(); return Number(process.hrtime.bigint() - s) / 1e6; };
  direct(); via(); // warm
  const diffs = [];
  for (let i = 0; i < 30; i++) { const d = i % 2 ? time(direct) : 0; const v = time(via); const d2 = i % 2 ? d : time(direct); diffs.push(v - d2); }
  diffs.sort((x, y) => x - y);
  const med = diffs[15];
  console.log(`  launcher overhead: median paired difference ${med.toFixed(1)} ms (a process spawn is ~100 ms here; resolving is ~0.4 ms in-process)`);
  // Process-spawn timings swing with machine load (a gate run is busy), so the hard assertions are on the launcher's own work:
  // resolving the newest root is sub-millisecond-class, and the paired spawn overhead must stay far below a full extra process.
  const { newestRoot } = await import(pathToFileURL(LAUNCHER).href);
  const N = 100, s0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) newestRoot({ CLAUDE_CONFIG_DIR: w.cfg }, w.roots["0.1.0"]);
  const resolveMs = Number(process.hrtime.bigint() - s0) / 1e6 / N;
  console.log(`  newestRoot(): ${resolveMs.toFixed(2)} ms per call`);
  assert.ok(resolveMs < 5, `resolving the newest root took ${resolveMs.toFixed(2)} ms`);
  assert.ok(med < 150, `median spawn overhead ${med.toFixed(1)} ms is more than a second node start`);
});

if (process.platform === "win32") await t("a differently cased spelling of the cache dir still counts as the same install dir", () => {
  const w = world("case", ["0.1.0", "0.2.0"], probe);
  w.writeJson({ plugins: { "maple-standard@maple-standard": [{ ...w.install("0.2.0"), installPath: w.roots["0.2.0"].toUpperCase() }] } });
  assert.equal(out(launch(w, "0.1.0", ["hooks/probe.mjs"])).v, "0.2.0");
});

rmSync(base, { recursive: true, force: true });
console.log(`\nall ${n} run-latest tests passed`);
