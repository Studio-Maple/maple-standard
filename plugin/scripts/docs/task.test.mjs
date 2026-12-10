#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const script = join(HERE, "task.mjs");
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };
const run = (args, env) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, ...env, MAPLE_ID_SHARED: "0" } });
const base = mkdtempSync(join(tmpdir(), "maple-task-cli-"));
try {
  const repo = join(base, "repo"); mkdirSync(repo);
  spawnSync("git", ["init"], { cwd: repo, encoding: "utf8" });
  const tasks = join(base, "ledger.md");
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ docs: { tasks }, maplework: { pmSession: "pm-test" } }));
  writeFileSync(tasks, "# Tasks\n\n## Inbox\n\n- [ ] **#T106 — Existing.** body\n", "utf8");
  const env = { MAPLE_ID_STORE_DIR: join(base, "ids") };

  let r = run(["--root", repo, "add", "Allocated", "--body", "new body", "--planned", "2026-12-20", "--by", "pm-x", "--set", "priority=P1", "--set", "status=review"], env);
  check("add allocates and inserts fields", r.status === 0 && /Added #T107: Allocated/.test(r.stdout) && /#T107 — Allocated\.\*\* new body\n  planned: 2026-12-20\n  by: pm-x\n  priority: P1\n  status: review/.test(readFileSync(tasks, "utf8")), r.stderr.trim());
  r = run(["--root", repo, "set", "107", "area=board", "status=blocked", "depends=#T106"], env);
  check("set updates valid fields", r.status === 0 && /area: board/.test(readFileSync(tasks, "utf8")) && /status: blocked/.test(readFileSync(tasks, "utf8")), r.stderr.trim());
  r = run(["--root", repo, "set", "107", "bogus=value"], env);
  check("set rejects invalid key", r.status !== 0 && /invalid task field/.test(r.stderr));
  r = run(["--root", repo, "set", "107", "status=nope"], env);
  check("set rejects invalid status", r.status !== 0 && /invalid status/.test(r.stderr));
  r = run(["--root", repo, "done", "107", "--no-evidence", "--why", "test fixture, no code"], env);
  check("done checks box and status", r.status === 0 && /- \[x\] \*\*#T107/.test(readFileSync(tasks, "utf8")) && /status: done/.test(readFileSync(tasks, "utf8")), r.stderr.trim());
  r = run(["--root", repo, "title", "107", "Renamed task"], env);
  check("title renames task", r.status === 0 && /#T107 — Renamed task\.\*\*/.test(readFileSync(tasks, "utf8")), r.stderr.trim());

  const project = join(base, "app-project"); const state = join(project, ".maplelens", "state"); mkdirSync(state, { recursive: true });
  const appTasks = join(base, "app-ledger.md"); writeFileSync(join(project, "maple.config.json"), JSON.stringify({ docs: { tasks: appTasks } })); writeFileSync(appTasks, "## Inbox\n\n- [ ] **#T1 — App task.** body\n");
  const desks = join(base, "desks.json"); writeFileSync(desks, JSON.stringify([{ tenant: "DemoApp", kind: "local", stateDir: state }]));
  r = run(["--app", "DemoApp", "list"], { ...env, MAPLE_DESKS_JSON: desks });
  check("--app resolves project from desks", r.status === 0 && /#T1 \[open\] App task/.test(r.stdout), r.stderr.trim());
  r = run(["--app", "Missing", "list"], { ...env, MAPLE_DESKS_JSON: desks });
  check("unknown app fails", r.status !== 0 && /Known local tenants: DemoApp/.test(r.stderr));
  // intentFolder: the desk's tasks file is <intentRepo>[/<intentFolder>]/tasks.md
  const mk = (name, desk) => { const p = join(base, name); mkdirSync(join(p, ".maplelens"), { recursive: true }); writeFileSync(join(p, ".maplelens", "desk.json"), JSON.stringify(desk)); return p; };
  const mi = join(base, "merged"); mkdirSync(join(mi, "appa"), { recursive: true });
  writeFileSync(join(mi, "tasks.md"), "## Inbox\n\n- [ ] **#T1 — Top task.** body\n"); writeFileSync(join(mi, "appa", "tasks.md"), "## Inbox\n\n- [ ] **#T2 — Folder task.** body\n");
  r = run(["--root", mk("p-folder", { intentRepo: mi, intentFolder: "appa" }), "list"], env);
  check("intentFolder present: list reads <intentRepo>/<folder>/tasks.md", r.status === 0 && /#T2 \[open\] Folder task/.test(r.stdout) && !/Top task/.test(r.stdout), r.stderr.trim());
  r = run(["--root", mk("p-nofolder", { intentRepo: mi }), "list"], env);
  check("intentFolder absent: list reads <intentRepo>/tasks.md (unchanged)", r.status === 0 && /#T1 \[open\] Top task/.test(r.stdout) && !/Folder task/.test(r.stdout), r.stderr.trim());
  r = run(["--root", mk("p-done", { intentRepo: mi, intentFolder: "appa" }), "done", "2", "--no-evidence", "--why", "test fixture"], env);
  check("intentFolder present: done writes the folder ledger only", r.status === 0 && /- \[x\] \*\*#T2/.test(readFileSync(join(mi, "appa", "tasks.md"), "utf8")) && /- \[ \] \*\*#T1/.test(readFileSync(join(mi, "tasks.md"), "utf8")), r.stderr.trim());
  // strict args (#T17): help prints usage and exits 0, an unknown flag exits 2, neither touches a ledger
  const ledgerBefore = readFileSync(tasks, "utf8");
  for (const f of ["--help", "-h"]) { r = run(["--root", repo, f], env); check(`${f}: usage, exit 0, nothing written`, r.status === 0 && /usage/i.test(r.stdout) && readFileSync(tasks, "utf8") === ledgerBefore); }
  r = run(["--root", repo, "list", "--help"], env);
  check("verb --help: usage, exit 0", r.status === 0 && /usage/i.test(r.stdout));
  r = run(["--root", repo, "--bogus", "list"], env);
  check("unknown flag: usage on stderr, exit 2", r.status === 2 && /usage/i.test(r.stderr) && readFileSync(tasks, "utf8") === ledgerBefore, r.stderr.trim());
  for (const args of [["list", "--bogus"], ["done", "107", "--bogus"], ["set", "107", "--bogus"], ["title", "107", "x", "--bogus"]]) { r = run(["--root", repo, ...args], env); check(`${args.join(" ")}: exit 2, ledger untouched`, r.status === 2 && /usage/i.test(r.stderr) && readFileSync(tasks, "utf8") === ledgerBefore, r.stderr.trim()); }
  r = run(["--root", repo, "add", "Nope", "--planned", "2026-12-20", "--bogus"], env);
  check("add with an unknown flag: exit 2, nothing written", r.status === 2 && readFileSync(tasks, "utf8") === ledgerBefore, r.stderr.trim());
  r = run(["--root", repo, "done", "999"], env);
  check("unknown ID fails", r.status !== 0 && /task #T999 not found/.test(r.stderr));
  // default `by:` from the real desk.json shape (floor.sources[] / floor.pmSession), session ids mapped to Desktop titles
  const sess = join(base, "sessions", "acct", "org"); mkdirSync(sess, { recursive: true });
  writeFileSync(join(sess, "local_11111111-aaaa.json"), JSON.stringify({ sessionId: "local_11111111-aaaa", title: "Alpha PM" }));
  writeFileSync(join(sess, "local_22222222-bbbb.json"), JSON.stringify({ sessionId: "local_22222222-bbbb", title: "Folder PM" }));
  const penv = { ...env, MAPLE_CLAUDE_SESSIONS_DIR: join(base, "sessions") };
  const pmAdd = (name, desk, extra = []) => { const proj = mk(`pm-${name}`, { intentRepo: join(base, `pm-${name}-intent`), ...desk }); const dir = join(base, `pm-${name}-intent`, desk.intentFolder ?? ""); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "tasks.md"), "# Tasks\n\n## Inbox\n"); const res = run(["--root", proj, ...extra, "add", "T", "--planned", "2026-12-20"], penv); return { res, text: res.status === 0 ? readFileSync(join(dir, "tasks.md"), "utf8") : "" }; };
  const sources = [{ app: "AppA", intentRepo: "r", intentFolder: "appa", pmSession: "local_22222222-bbbb" }, { app: "AppB", intentRepo: "r", intentFolder: "appb", pmSession: "local_11111111-aaaa" }];
  let pm = pmAdd("folder", { intentFolder: "appa", floor: { pmSession: "Top PM", sources } });
  check("by: source matched by intentFolder, id mapped to its Desktop title", pm.res.status === 0 && /by: Folder PM/.test(pm.text), pm.res.stderr.trim());
  pm = pmAdd("app", { floor: { pmSession: "Top PM", sources } });
  check("by: no folder or app match falls to floor.pmSession", pm.res.status === 0 && /by: Top PM/.test(pm.text), pm.res.stderr.trim());
  const appDir = join(base, "pm-appmatch-intent"); mkdirSync(appDir, { recursive: true }); writeFileSync(join(appDir, "tasks.md"), "# Tasks\n\n## Inbox\n");
  const appProj = mk("pm-appmatch", { intentRepo: appDir, floor: { pmSession: "Top PM", sources } });
  const desks2 = join(base, "desks2.json"); writeFileSync(desks2, JSON.stringify([{ tenant: "AppB", kind: "local", stateDir: join(appProj, ".maplelens", "state") }]));
  r = run(["--app", "AppB", "add", "T", "--planned", "2026-12-20"], { ...penv, MAPLE_DESKS_JSON: desks2 });
  check("by: source matched by --app, id mapped to its Desktop title", r.status === 0 && /by: Alpha PM/.test(readFileSync(join(appDir, "tasks.md"), "utf8")), r.stderr.trim());
  pm = pmAdd("top", { floor: { pmSession: "Top PM" } });
  check("by: top-level floor.pmSession fallback", pm.res.status === 0 && /by: Top PM/.test(pm.text), pm.res.stderr.trim());
  pm = pmAdd("raw", { floor: { sources: [{ app: "Z", intentFolder: "", pmSession: "local_99999999-zzzz" }], pmSession: "local_99999999-zzzz" } });
  check("by: an unmapped session id stays raw", pm.res.status === 0 && /by: local_99999999-zzzz/.test(pm.text), pm.res.stderr.trim());
  pm = pmAdd("legacy", { pmSession: "local_11111111-aaaa" });
  check("by: legacy top-level pmSession id also maps to its title", pm.res.status === 0 && /by: Alpha PM/.test(pm.text), pm.res.stderr.trim());
  // add creates the missing `## Inbox` (before the first `##` section, after the title; top of an empty file)
  const addTo = (name, initial) => { const p = join(base, name); mkdirSync(join(p, "r"), { recursive: true }); spawnSync("git", ["init"], { cwd: join(p, "r"), encoding: "utf8" }); const f = join(p, "ledger.md"); writeFileSync(join(p, "r", "maple.config.json"), JSON.stringify({ docs: { tasks: f } })); writeFileSync(f, initial, "utf8"); const res = run(["--root", join(p, "r"), "add", "New one", "--planned", "2026-12-20", "--by", "pm-x"], env); return { res, text: readFileSync(f, "utf8") }; };
  let a = addTo("noinbox", "# Tasks\n\nintro\n\n## Done\n\n- [x] **#T3 — Old.** body\n");
  check("add without an Inbox heading: creates it after the title, before the first section, and adds there", a.res.status === 0 && /^# Tasks\n\nintro\n\n## Inbox\n\n- \[ \] \*\*#T\d+ — New one\.\*\*[\s\S]*## Done\n/.test(a.text), a.res.stderr.trim() + JSON.stringify(a.text));
  a = addTo("hasinbox", "# Tasks\n\n## Inbox\n\n- [ ] **#T5 — Seed.** body\n\n## Done\n");
  check("add with an Inbox: unchanged placement, one Inbox heading", a.res.status === 0 && (a.text.match(/^## Inbox$/gm) ?? []).length === 1 && /## Inbox\n\n- \[ \] \*\*#T\d+ — New one/.test(a.text), a.res.stderr.trim());
  a = addTo("emptyfile", "");
  check("add to an empty file: Inbox at the very top, task under it", a.res.status === 0 && /^## Inbox\n\n- \[ \] \*\*#T\d+ — New one\./.test(a.text), a.res.stderr.trim() + JSON.stringify(a.text));
  { // two parallel first adds on a ledger with no Inbox: both tasks survive, one heading
    const p = join(base, "race", "r"); mkdirSync(p, { recursive: true }); spawnSync("git", ["init"], { cwd: p, encoding: "utf8" });
    const f = join(base, "race", "ledger.md"); writeFileSync(join(p, "maple.config.json"), JSON.stringify({ docs: { tasks: f } })); writeFileSync(f, "# Tasks\n\n## Done\n", "utf8");
    const go = (title) => new Promise((res) => { const c = spawn(process.execPath, [script, "--root", p, "add", title, "--planned", "2026-12-20", "--by", "pm-x"], { env: { ...process.env, ...env, MAPLE_ID_SHARED: "0" } }); let err = ""; c.stderr.on("data", (d) => (err += d)); c.on("close", (code) => res({ code, err })); });
    const rs = await Promise.all([go("Race A"), go("Race B"), go("Race C")]);
    const text = readFileSync(f, "utf8");
    check("parallel first adds without an Inbox: all tasks kept, one Inbox heading", rs.every((x) => x.code === 0) && /Race A/.test(text) && /Race B/.test(text) && /Race C/.test(text) && (text.match(/^## Inbox$/gm) ?? []).length === 1, JSON.stringify(rs.map((x) => x.err)) + text);
  }
  { // nested ask: option lines survive set / done verbatim (a new field lands before them, never between ask: and its options)
    const p = join(base, "askrt", "r"); mkdirSync(p, { recursive: true }); spawnSync("git", ["init"], { cwd: p, encoding: "utf8" });
    const f = join(base, "askrt", "ledger.md"); writeFileSync(join(p, "maple.config.json"), JSON.stringify({ docs: { tasks: f } }));
    const block = "  waits: owner — Deploy 1.4.2 to production?\n  why: Smoke tests passed; fixes the dialer crash.\n  ask:\n    - Deploy now — ships tonight: see notes (recommended)\n    - Not yet — wait for Monday\n";
    writeFileSync(f, `# Tasks\n\n## Inbox\n\n- [ ] **#T5 — Ship 1.4.2.** body\n  planned: 2026-12-10\n  by: pm-x\n${block}\n- [ ] **#T6 — Next.** body\n  planned: 2026-12-11\n  by: pm-x\n`, "utf8");
    let q = run(["--root", p, "set", "5", "planned=2026-12-15", "area=release", "why=Short reason"], env);
    let t5 = readFileSync(f, "utf8");
    check("set keeps nested ask: options verbatim and in place; a new field lands after the whole block, never between ask: and its options", q.status === 0 && t5.includes("  ask:\n    - Deploy now — ships tonight: see notes (recommended)\n    - Not yet — wait for Monday\n") && /wait for Monday\n  area: release\n/.test(t5) && /planned: 2026-12-15/.test(t5) && /why: Short reason/.test(t5), q.stderr.trim() + t5);
    q = run(["--root", p, "done", "5", "--no-evidence", "--why", "test fixture"], env);
    t5 = readFileSync(f, "utf8");
    check("done keeps the ask: block verbatim", q.status === 0 && t5.includes("  ask:\n    - Deploy now — ships tonight: see notes (recommended)\n    - Not yet — wait for Monday\n") && /- \[x\] \*\*#T5/.test(t5) && /#T6 — Next/.test(t5), q.stderr.trim());
    writeFileSync(f, "# Tasks\n\n## Inbox\n\n- [ ] #T9 Plain line without the bold title\n", "utf8");
    q = run(["--root", p, "set", "9", "planned=2026-12-20"], env);
    check("a line not in the ledger format (`- [ ] #T9 Plain`, no bold `**#T9 — Title.**`) is not a task: not found, file untouched", q.status !== 0 && /task #T9 not found/.test(q.stderr) && readFileSync(f, "utf8").includes("#T9 Plain line"), q.stderr.trim());
  }
  a = addTo("notitle", "## Done\n\n- [x] **#T3 — Old.** body\n");
  check("add to a file with no title: Inbox at the very top", a.res.status === 0 && /^## Inbox\n\n- \[ \] \*\*#T\d+ — New one[\s\S]*## Done/.test(a.text), a.res.stderr.trim());
} finally { rmSync(base, { recursive: true, force: true }); }
if (failed) { console.error(`${failed} assertion(s) FAILED`); process.exit(1); }
console.log("task: all assertions passed.");
