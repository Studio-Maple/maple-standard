#!/usr/bin/env node
/**
 * guards.test.mjs — fixture-driven contract tests for every guard module behind plugin/hooks/guard.mjs (D065).
 * Each fixtures/<guard>.json is an array of suites: { setup, cases }. A case is a tool call plus the verdict
 * the dispatcher must reach for it (allow | deny | ask | warn) and an optional message regex.
 *   setup.config  maple.config.json written into a fresh temp project (omit for none)
 *   setup.git     true -> `git init` + one commit in the project
 *   setup.linked  ["w1"] -> real linked worktrees created at .worktrees/<name>
 *   setup.links   [{at,to}] real junction/symlink at <root>/at -> <root>/to (unlinked before teardown)
 *   setup.files   { "package.json": "..." } extra files
 *   setup.approval  (needs git) writes <git-dir>/maple/prod-migration-approval.json: { projectRef, versions, issuedAgoMinutes=0,
 *                   ttlMinutes=30, issuedBy="owner-cli" } or { raw: <object|string written verbatim> }
 * Strings in a case may use {ROOT} (the temp project, forward slashes). Plain node, exits non-zero on failure:
 *   node plugin/scripts/hooks/guards.test.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { evaluate } = await import(pathToFileURL(join(HERE, "..", "..", "hooks", "guard.mjs")).href);

const fwd = (p) => p.replace(/\\/g, "/");
const shortName = (p) => { const r = spawnSync("powershell", ["-NoProfile", "-Command", `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${p}').ShortPath`], { encoding: "utf8", windowsHide: true }); return r.status === 0 && r.stdout.trim() ? fwd(r.stdout.trim()) : p; };
const expand = (v, root) => v.replaceAll("{ROOT_BACKSLASH_UPPER}", root.replace(/\//g, "\\").toUpperCase()).replaceAll("{ROOT_SHORT}", v.includes("{ROOT_SHORT}") && process.platform === "win32" ? shortName(root) : root).replaceAll("{BS}", "\\").replaceAll("{TMP}", fwd(tmpdir())).replaceAll("{ROOT}", root);
const sub = (v, root) => (typeof v === "string" ? expand(v, root) : Array.isArray(v) ? v.map((x) => sub(x, root)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x, root)])) : v);
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });

function makeProject(setup = {}) {
  const root = fwd(realpathSync.native(mkdtempSync(join(tmpdir(), "guards-"))));
  if (setup.config) writeFileSync(join(root, "maple.config.json"), JSON.stringify(sub(setup.config, root), null, 2));
  for (const [f, content] of Object.entries(setup.files ?? {})) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), sub(content, root));
  }
  if (setup.git || setup.linked || setup.approval) {
    git(root, "init", "-q", "-b", "main");
    git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
    for (const w of setup.linked ?? []) git(root, "worktree", "add", "-q", `.worktrees/${w}`, "-b", `agent/${w}`);
  }
  for (const l of setup.links ?? []) { // setup.links [{at,to}] -> real junction (Windows) / symlink, paths relative to the project
    mkdirSync(dirname(join(root, l.at)), { recursive: true });
    symlinkSync(join(root, l.to), join(root, l.at), process.platform === "win32" ? "junction" : "dir");
  }
  if (setup.approval) {
    const a = setup.approval;
    const now = Date.now();
    const issued = now - (a.issuedAgoMinutes ?? 0) * 60_000;
    const body = a.raw ?? { projectRef: a.projectRef, versions: a.versions, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + (a.ttlMinutes ?? 30) * 60_000).toISOString(), issuedBy: a.issuedBy ?? "owner-cli" };
    mkdirSync(join(root, ".git", "maple"), { recursive: true });
    writeFileSync(join(root, ".git", "maple", "prod-migration-approval.json"), typeof body === "string" ? body : JSON.stringify(body));
  }
  return root;
}

const verdictOf = (res) => (res.deny ? "deny" : res.ask ? "ask" : res.warns.length ? "warn" : "allow");

let failed = 0;
let total = 0;
const dir = join(HERE, "fixtures");
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const suites = JSON.parse(readFileSync(join(dir, file), "utf8"));
  console.log(`\n=== ${file} ===`);
  for (const suite of suites) {
    const root = makeProject(suite.setup);
    // setup.isolateTemp: point the OS temp dirs at a fresh folder so the project (made in the real temp dir) is not "in temp"
    const savedTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
    const zone = suite.setup?.isolateTemp ? realpathSync.native(mkdtempSync(join(tmpdir(), "tempzone-"))) : null;
    if (zone) Object.assign(process.env, { TEMP: zone, TMP: zone, TMPDIR: zone });
    try {
      for (const c of suite.cases) {
        total++;
        const cwd = sub(c.cwd ?? "{ROOT}", root);
        const input = sub(c.input, root);
        const savedEnv = Object.fromEntries(Object.keys(c.env ?? {}).map((k) => [k, process.env[k]]));
        Object.assign(process.env, c.env ?? {});
        const res = await evaluate({ tool_name: c.tool ?? "Bash", cwd, tool_input: input });
        for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        const got = verdictOf(res);
        const text = res.deny || res.ask || res.warns.join("\n");
        const okVerdict = got === c.expect;
        const okMatch = !c.match || new RegExp(c.match, "i").test(text);
        const label = `${c.tool ?? "Bash"} ${c.name ?? JSON.stringify(input).slice(0, 80)}`;
        if (okVerdict && okMatch) console.log(`  PASS  ${c.expect.padEnd(5)} ${label}`);
        else { failed++; console.log(`  FAIL  want ${c.expect}${c.match ? ` /${c.match}/` : ""}, got ${got} — ${label}\n        ${text.slice(0, 240)}`); }
      }
    } finally {
      if (zone) { for (const [k, v] of Object.entries(savedTemp)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } rmSync(zone, { recursive: true, force: true }); }
      for (const l of suite.setup?.links ?? []) { try { unlinkSync(join(root, l.at)); } catch { try { rmdirSync(join(root, l.at)); } catch { /* gone */ } } }
      for (const w of suite.setup?.linked ?? []) git(root, "worktree", "remove", "--force", `.worktrees/${w}`);
      rmSync(root, { recursive: true, force: true });
    }
  }
}
console.log(`\n${total - failed}/${total} guard cases passed`);
process.exit(failed ? 1 : 0);
