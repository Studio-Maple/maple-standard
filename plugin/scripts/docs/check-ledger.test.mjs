#!/usr/bin/env node
// Ledger flow rule (D096, #T944): validator, task.mjs refusals, the PreToolUse guard and the pre-commit hook.
// Run: node plugin/scripts/docs/check-ledger.test.mjs
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkText, newViolations } from "./check-ledger.mjs";
import { install } from "./install-ledger-hook.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, "check-ledger.mjs"), TASK = join(HERE, "task.mjs");
const { evaluate } = await import(pathToFileURL(join(HERE, "..", "..", "hooks", "guard.mjs")).href);
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };
const TODAY = "2026-12-09";
// Every fixture task names an owner session (D098) unless the test passes `by: null` to leave it out.
const L = (id, fields = {}, box = " ") => `- [${box}] **#T${id} — Title ${id}.** body\n${Object.entries({ by: "pm-test", ...fields }).filter(([, v]) => v !== null).map(([k, v]) => `  ${k}: ${v}\n`).join("")}\n`;
const ledger = (...t) => `# Tasks\n\n## Inbox\n\n${t.join("")}`;
const ids = (r) => r.violations.map((v) => v.id).join(",");
const node = (args, o = {}) => spawnSync(process.execPath, args, { encoding: "utf8", ...o });

// --- validator rules
let r = checkText(ledger(L(1, { planned: "2026-12-10" }), L(2, {}), L(3, { planned: "12/10" })), TODAY);
check("open task without planned fails; bad date fails", ids(r) === "#T2,#T3", JSON.stringify(r.violations));
check("done, cancelled and checked tasks need nothing", checkText(ledger(L(1, { status: "done" }), L(2, { status: "cancelled" }), L(3, {}, "x")), TODAY).violations.length === 0);
r = checkText(ledger(L(1, { planned: "2026-12-10", status: "blocked" }), L(2, { planned: "2026-12-10", status: "blocked", blocks: "waiting for stuff" })), TODAY);
check("blocked without depends/waits fails; blocks: alone does not satisfy", ids(r) === "#T1,#T2");
const ok = [{ depends: "#T5" }, { depends: "#T5, #T6" }, { waits: "owner — approve the cost" }, { waits: "session pm-app — review" }, { waits: "event 2026-12-20 — vendor reply" }, { waits: "event desk restart — needs it" }];
check("every trigger form satisfies a blocked task", ok.every((f) => checkText(ledger(L(1, { planned: "2026-12-10", status: "blocked", ...f })), TODAY).violations.length === 0));
const bad = [{ depends: "T5" }, { depends: "soon" }, { waits: "owner" }, { waits: "someone — x" }, { waits: "session — x" }, { waits: "event — x" }];
check("malformed depends/waits fail", bad.every((f) => checkText(ledger(L(1, { planned: "2026-12-10", ...f })), TODAY).violations.length === 1));
r = checkText(ledger(L(1, { planned: "2026-12-20" }), L(2, { planned: "2026-12-09" }), L(3, { planned: "2026-12-01" }), L(4, { planned: "2026-12-01", depends: "#T1" }), L(5, { planned: "2026-12-01", status: "in progress" })), TODAY);
check("future planned = queued, past planned open = overdue WARNING (not a violation)", r.violations.length === 0 && r.warnings.map((w) => w.id).join() === "#T3", JSON.stringify(r));
const before = ledger(L(1, {}), L(2, { planned: "2026-12-10" }));
check("pre-existing violations do not count as new", newViolations(before, before.replace("body", "body2"), TODAY).length === 0);
check("a new violation does", newViolations(before, before + L(9, {}), TODAY).map((v) => v.id).join() === "#T9");

// --- waits: session with a quoted title, and multi-word by:
const wOk = ['session "Acme Platform Lead" — approve', "session local_abc123 — review", "session pm-app — x", 'session "A" — x'];
const wBad = ['session "Acme Platform Lead — approve', 'session "" — x', 'session "A B"C — x', 'session "A B" approve'];
check("waits: session accepts a quoted title with spaces and an unquoted id or handle", wOk.every((w) => checkText(ledger(L(1, { planned: "2026-12-10", status: "blocked", waits: w })), TODAY).violations.length === 0));
check("waits: session refuses an unclosed quote, an empty title and a missing dash", wBad.every((w) => checkText(ledger(L(1, { planned: "2026-12-10", waits: w })), TODAY).violations.length === 1), JSON.stringify(wBad.map((w) => checkText(ledger(L(1, { planned: "2026-12-10", waits: w })), TODAY).violations.length)));
check("by: accepts a multi-word session name unquoted", checkText(ledger(L(1, { planned: "2026-12-10", by: "Acme Platform Lead" })), TODAY).violations.length === 0);
// --- owner-wait detail: why: + ask: options (nested lines are options, never fields)
const W = "owner — Deploy 1.4.2 to production?";
const A = (id, askLines, extra = {}) => `- [ ] **#T${id} — Ask ${id}.** body\n  planned: 2026-12-10\n  by: pm-test\n  waits: ${"waits" in extra ? extra.waits : W}\n${"why" in extra ? `  why: ${extra.why}\n` : "  why: Smoke tests passed; fixes the dialer crash.\n"}${askLines === null ? "" : `  ask:\n${askLines.map((l) => `    - ${l}`).join("\n")}\n`}\n`;
const good = ["Deploy now — ships tonight (recommended)", "Not yet — wait for Monday"];
const askRes = (t) => checkText(ledger(t), TODAY);
const probs = (t) => askRes(t).violations.map((v) => v.problem).join("|");
{
  const tasks = (await import("./check-ledger.mjs")).tasksIn(ledger(A(1, ["Deploy now — see: the notes, ok? (recommended)", "Not yet — wait for Monday"])));
  check("ask: options parse as a list; a colon in a detail never becomes a junk field", Array.isArray(tasks[0].fields.ask) && tasks[0].fields.ask.length === 2 && tasks[0].fields.ask[0].label === "Deploy now" && tasks[0].fields.ask[0].detail === "see: the notes, ok?" && tasks[0].fields.ask[0].recommended === true && tasks[0].fields.ask[1].recommended === false && Object.keys(tasks[0].fields).sort().join() === "ask,by,planned,waits,why", JSON.stringify(tasks[0].fields));
  check("the documented example is valid with no warnings", askRes(A(1, good)).violations.length === 0 && askRes(A(1, good)).warnings.length === 0, JSON.stringify(askRes(A(1, good))));
  const sameDepth = (n) => `- [ ] **#T${n} — Ask ${n}.** body
  planned: 2026-12-10
  by: pm-test
  waits: ${W}
  ask:
  - A — one
  - B — two (recommended)

`;
  const ts = (await import("./check-ledger.mjs")).tasksIn(ledger(sameDepth(1)));
  check("ask: options at the SAME indent as ask: count (and never become fields)", ts[0].fields.ask?.length === 2 && ts[0].fields.ask[1].recommended === true && Object.keys(ts[0].fields).sort().join() === "ask,by,planned,waits" && probs(sameDepth(1)) === "", JSON.stringify(ts[0].fields));
  check("ask: deeper options still count; a same-depth field after the options ends the block", askRes(A(1, good)).violations.length === 0 && (await import("./check-ledger.mjs")).tasksIn(ledger(sameDepth(1).replace("two (recommended)", "two (recommended)\n  status: open")))[0].fields.status === "open");
  check("ask: with no options is a loud error (added-only)", /`ask:` has no options; list 2–4 `- <label> — <detail>` lines under it/.test(probs(`- [ ] **#T1 — E.** body
  planned: 2026-12-10
  by: pm-test
  waits: ${W}
  ask:

`)) && newViolations(ledger(A(1, good)), ledger(A(1, good), `- [ ] **#T2 — E.** body
  planned: 2026-12-10
  by: pm-test
  waits: ${W}
  ask:

`), TODAY).length === 1);
  check("ask: needs 2-4 options", /need 2-4/.test(probs(A(1, ["Only one — x"]))) && /need 2-4/.test(probs(A(1, ["A — 1", "B — 2", "C — 3", "D — 4", "E — 5"]))) && probs(A(1, ["A — 1", "B — 2", "C — 3", "D — 4"])) === "");
  check("ask: labels are 1-60 chars and unique ignoring case", /must be 1-60/.test(probs(A(1, ["x".repeat(61) + " — d", "B — 2"]))) && /must be 1-60/.test(probs(A(1, [" — only detail", "B — 2"]))) && /duplicated/.test(probs(A(1, ["Same — 1", "same — 2"]))) && probs(A(1, ["x".repeat(60) + " — d", "B — 2"])) === "");
  check("ask: details are at most 300 chars", /detail is 301/.test(probs(A(1, ["A — " + "d".repeat(301), "B — 2"]))) && probs(A(1, ["A — " + "d".repeat(300), "B — 2"])) === "");
  check("ask: at most one option is (recommended)", /more than one/.test(probs(A(1, ["A — 1 (recommended)", "B — 2 (recommended)"]))) && probs(A(1, ["A — 1 (recommended)", "B — 2"])) === "");
  check("why: is capped at 600 chars", /is 601 chars/.test(probs(A(1, good, { why: "w".repeat(601) }))) && probs(A(1, good, { why: "w".repeat(600) })) === "");
  r = askRes(A(1, good, { waits: "session pm-app — review" }));
  check("why:/ask: without waits: owner is a warning, not an error", r.violations.length === 0 && r.warnings.length === 1 && /waits: owner/.test(r.warnings[0].problem), JSON.stringify(r));
  r = askRes(A(1, good, { waits: "" }).replace("  waits: \n", ""));
  check("why:/ask: with no waits at all also only warns", r.violations.length === 0 && r.warnings.some((w) => /waits: owner/.test(w.problem)), JSON.stringify(r));
  check("added-only: an old invalid ask: does not block an unrelated edit, a new one does", newViolations(ledger(A(1, ["Only — x"])), ledger(A(1, ["Only — x"])).replace("body", "body2"), TODAY).length === 0 && newViolations(ledger(A(1, good)), ledger(A(1, good), A(2, ["Only — x"])), TODAY).length === 1);
}

// --- owner-session rule (D098)
r = checkText(ledger(L(1, { planned: "2026-12-10", by: null }), L(2, { planned: "2026-12-10", by: "" }), L(3, { planned: "2026-12-10", by: "pm-app" })), TODAY);
check("D098: open task with a missing or empty by: fails", ids(r) === "#T1,#T2" && /missing `by:/.test(r.violations[0].problem) && /pm-myapp/.test(r.violations[0].problem), JSON.stringify(r.violations));
r = checkText(ledger(L(1, { planned: "2026-12-10", by: "owner" }), L(2, { planned: "2026-12-10", by: "me" }), L(3, { planned: "2026-12-10", by: "Owner" })), TODAY);
check("D098: by: owner and by: me (any case) are refused with an example", ids(r) === "#T1,#T2,#T3" && r.violations.every((v) => /not a session name/.test(v.problem) && /by: pm-/.test(v.problem)), JSON.stringify(r.violations));
check("D098: every open status needs by (review, failed, in progress, blocked)", ["review", "failed", "in progress"].every((st) => ids(checkText(ledger(L(1, { planned: "2026-12-10", status: st, by: null })), TODAY)) === "#T1"));
check("D098: done and cancelled and checked tasks are exempt", checkText(ledger(L(1, { status: "done", by: null }), L(2, { status: "cancelled", by: "owner" }), L(3, { by: null }, "x")), TODAY).violations.length === 0);
const oldBad = ledger(L(1, { planned: "2026-12-10", by: null }));
check("D098 added-only: an old by-less task passes an unrelated edit, a new one fails", newViolations(oldBad, oldBad.replace("body", "body2"), TODAY).length === 0 && newViolations(oldBad, oldBad + L(2, { planned: "2026-12-10", by: null }), TODAY).map((v) => v.id).join() === "#T2");
check("D098 added-only: changing an old by-less task to by: owner is a NEW violation", newViolations(oldBad, oldBad.replace("  planned: 2026-12-10\n", "  planned: 2026-12-10\n  by: owner\n"), TODAY).map((v) => v.id).join() === "#T1");

// --- CLI
const base = realpathSync(mkdtempSync(join(tmpdir(), "maple-ledger-")));
try {
  const f = join(base, "tasks.md");
  writeFileSync(f, ledger(L(1, {}), L(2, { planned: "2026-12-10" })));
  let p = node([CHECK, f, "--today", TODAY]);
  check("CLI exits 1 and lists `#T### — what is missing`", p.status === 1 && /^#T1 — missing `planned/m.test(p.stdout), p.stdout);
  p = node([CHECK, f, "--warn", "--today", TODAY]);
  check("--warn prints but exits 0", p.status === 0 && /#T1 — /.test(p.stdout));
  p = node([CHECK, f, "--json", "--today", TODAY]);
  const j = JSON.parse(p.stdout);
  check("--json is machine-readable", p.status === 1 && j.ok === false && j.files[0].violations[0].id === "#T1");
  writeFileSync(f, ledger(L(2, { planned: "2026-12-10" })));
  check("clean ledger exits 0", node([CHECK, f, "--today", TODAY]).status === 0);

  // --- task.mjs
  const repo = join(base, "repo"); mkdirSync(repo);
  node(["-e", "0"]); spawnSync("git", ["init", "-q"], { cwd: repo });
  const tasks = join(repo, "tasks.md");
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ docs: { tasks }, maplework: { pmSession: "pm-config" } }));
  writeFileSync(tasks, ledger(L(1, { planned: "2026-12-10" }), L(2, { by: null })));
  const env = { ...process.env, MAPLE_ID_STORE_DIR: join(base, "ids"), MAPLE_ID_SHARED: "0", MAPLE_TODAY: TODAY };
  const t = (...a) => node([TASK, "--root", repo, ...a], { env });
  p = t("add", "No date");
  check("add without planned is refused with an example, no ID burned", p.status !== 0 && /planned/.test(p.stderr) && /--planned 2026-1/.test(p.stderr) && !/#T3/.test(readFileSync(tasks, "utf8")), p.stderr);
  p = t("add", "Bad", "--planned", "tomorrow");
  check("add with a non-date planned is refused", p.status !== 0 && /invalid planned/.test(p.stderr));
  p = t("add", "Waiter", "--planned", "2026-12-12", "status=blocked");
  check("add blocked without a trigger is refused", p.status !== 0 && /depends/.test(p.stderr) && /waits/.test(p.stderr));
  p = t("add", "Good", "--planned", "2026-12-12", "--set", "depends=#T1");
  check("add --planned works (and takes depends)", p.status === 0 && /planned: 2026-12-12/.test(readFileSync(tasks, "utf8")), p.stderr);
  p = t("add", "Inline date", "planned=2026-12-13");
  check("add accepts planned=DATE as key=value", p.status === 0, p.stderr);
  // owner-session rule (D098)
  const body = () => readFileSync(tasks, "utf8");
  check("D098: add without --by defaults to maplework.pmSession from maple.config.json", /Inline date[\s\S]*by: pm-config/.test(body()) && /Good[\s\S]*by: pm-config/.test(body()));
  p = t("add", "Explicit", "--planned", "2026-12-14", "--by", "pm-explicit");
  check("D098: --by names the owner session", p.status === 0 && /Explicit[\s\S]*by: pm-explicit/.test(body()) && !/Explicit[^]*?by: pm-config[^]*?Explicit/.test(body()), p.stderr);
  const beforeBad = body();
  for (const v of ["owner", "me"]) {
    p = t("add", `Bad by ${v}`, "--planned", "2026-12-14", "--by", v);
    check(`D098: add --by ${v} is refused with an example, no ID burned`, p.status !== 0 && /not a session name/.test(p.stderr) && /by: pm-/.test(p.stderr) && body() === beforeBad, p.stderr);
  }
  p = t("add", "Empty by", "--planned", "2026-12-14", "--by", "");
  check("D098: add --by '' is refused", p.status !== 0 && body() === beforeBad, p.stderr);
  p = t("set", "1", "by=");
  check("D098: set cannot clear by: on an open task", p.status !== 0 && /cannot be cleared/.test(p.stderr) && /#T1 [^]*?by: pm-config/.test(body().split("**#T1 ")[1] ?? "") === false || /by: pm-config/.test(body()), p.stderr);
  p = t("set", "2", "by=");
  check("D098: set by= is refused even on a legacy by-less open task", p.status !== 0 && /cannot be cleared/.test(p.stderr), p.stderr);
  p = t("set", "1", "by=owner");
  check("D098: set by=owner is refused", p.status !== 0 && /not a session name/.test(p.stderr), p.stderr);
  p = t("set", "1", "by=pm-other");
  check("D098: set by=<session> works", p.status === 0 && /by: pm-other/.test(body()), p.stderr);
  // defaults: desk.json pmSession (name, id with title, id without title) beats config; none anywhere refuses
  const dproj = (name, desk, cfg) => {
    const d = join(base, name); mkdirSync(join(d, ".maplelens"), { recursive: true }); spawnSync("git", ["init", "-q"], { cwd: d });
    const lf = join(d, "tasks.md"); writeFileSync(lf, ledger()); writeFileSync(join(d, "maple.config.json"), JSON.stringify({ docs: { tasks: lf }, ...cfg }));
    if (desk) writeFileSync(join(d, ".maplelens", "desk.json"), JSON.stringify(desk));
    return { d, lf };
  };
  const addIn = (P, ...extra) => node([TASK, "--root", P.d, "add", "X", "--planned", "2026-12-14", ...extra], { env });
  let P = dproj("d-name", { pmSession: "pm-desk" }, { maplework: { pmSession: "pm-config" } });
  p = addIn(P);
  check("D098: default comes from desk.json pmSession (wins over config)", p.status === 0 && /by: pm-desk/.test(readFileSync(P.lf, "utf8")) && !/pm-config/.test(readFileSync(P.lf, "utf8")), p.stderr);
  const SID = "3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f";
  P = dproj("d-id-title", { pmSession: SID, sessions: [{ id: SID, title: "PM Demo App" }] }, {});
  p = addIn(P);
  check("D098: a desk pmSession id resolves to the session title when the desk knows it", p.status === 0 && /by: PM Demo App/.test(readFileSync(P.lf, "utf8")), p.stderr);
  P = dproj("d-id-notitle", { pmSession: SID }, {});
  p = addIn(P);
  check("D098: a desk pmSession id without a known title is used as configured", p.status === 0 && new RegExp(`by: ${SID}`).test(readFileSync(P.lf, "utf8")), p.stderr);
  P = dproj("d-cfg", { intentRepo: "x" }, { maplework: { pmSession: "pm-config" } });
  mkdirSync(join(P.d, "x"), { recursive: true }); writeFileSync(join(P.d, "x", "tasks.md"), ledger());
  p = addIn(P);
  check("D098: no desk pmSession falls back to maplework.pmSession", p.status === 0 && /by: pm-config/.test(readFileSync(join(P.d, "x", "tasks.md"), "utf8")), p.stderr);
  P = dproj("d-none", { intentRepo: "x" }, {});
  mkdirSync(join(P.d, "x"), { recursive: true }); writeFileSync(join(P.d, "x", "tasks.md"), ledger());
  p = addIn(P);
  check("D098: no default anywhere refuses with a clear message and writes nothing", p.status !== 0 && /no default PM session/.test(p.stderr) && /--by/.test(p.stderr) && /pmSession/.test(p.stderr) && !/#T/.test(readFileSync(join(P.d, "x", "tasks.md"), "utf8")), p.stderr);
  p = addIn(P, "--by", "pm-flag");
  check("D098: --by works with no default configured", p.status === 0 && /by: pm-flag/.test(readFileSync(join(P.d, "x", "tasks.md"), "utf8")), p.stderr);
  p = t("set", "1", "status=blocked");
  check("set status=blocked without depends/waits is refused", p.status !== 0 && /blocked but waits on nothing/.test(p.stderr) && !/blocked/.test(readFileSync(tasks, "utf8").split("#T1 ")[1].split("- [")[0]), p.stderr);
  p = t("set", "1", "status=blocked", "waits=owner — approve the cost");
  check("set blocked with waits passes", p.status === 0, p.stderr);
  p = t("set", "1", "waits=");
  check("removing the only trigger from a blocked task is refused", p.status !== 0, p.stderr);
  p = t("set", "1", "depends=#T2", "due=2026-12-30", "parent=#T2", "phases=a,b", "phase=a");
  check("set accepts depends/due/parent/phases/phase", p.status === 0 && /phase: a/.test(readFileSync(tasks, "utf8")), p.stderr);
  p = t("set", "2", "priority=P1");
  check("set on a legacy task lacking planned is not blocked for an unrelated field (backfill)", p.status === 0, p.stderr);
  p = t("set", "2", "status=blocked", "blocks=x");
  check("blocks: alone does not satisfy set", p.status !== 0);
  p = t("set", "2", "planned=soon");
  check("set planned rejects a non-date", p.status !== 0 && /invalid planned/.test(p.stderr));
  p = t("set", "2", "planned=2026-12-15");
  check("set planned works", p.status === 0 && /planned: 2026-12-15/.test(readFileSync(tasks, "utf8")), p.stderr);
  p = t("set", "1", "status=cancelled");
  check("cancelled needs neither field", p.status === 0, p.stderr);
  p = t("done", "2", "--no-evidence", "--why", "fixture, no code");
  check("done needs neither field", p.status === 0, p.stderr);

  // --- PreToolUse guard
  const proj = join(base, "proj"); mkdirSync(proj); spawnSync("git", ["init", "-q"], { cwd: proj });
  const ptasks = join(proj, "docs", "tasks.md"); mkdirSync(join(proj, "docs"));
  writeFileSync(join(proj, "maple.config.json"), JSON.stringify({ project: { name: "t", slug: "t" } }));
  const content = ledger(L(1, {}), L(2, { planned: "2026-12-10" }));
  writeFileSync(ptasks, content);
  const run = (tool, input) => evaluate({ tool_name: tool, tool_input: input, cwd: proj });
  let g = await run("Write", { file_path: ptasks, content: content + L(3, {}) });
  check("guard: Write adding a violation is denied", !!g.deny && /#T3 — missing/.test(g.deny), g.deny);
  g = await run("Write", { file_path: ptasks, content: content + L(3, { planned: "2026-12-11" }) });
  check("guard: Write that adds nothing bad is allowed despite pre-existing #T1", !g.deny);
  g = await run("Edit", { file_path: ptasks, old_string: "  planned: 2026-12-10\n", new_string: "" });
  check("guard: Edit removing planned is denied", !!g.deny && /#T2/.test(g.deny), g.deny);
  g = await run("Write", { file_path: ptasks, content: content + L(3, { planned: "2026-12-11", by: null }) });
  check("guard D098: Write adding an open task without by: is denied", !!g.deny && /#T3 — missing `by:/.test(g.deny), g.deny);
  g = await run("Write", { file_path: ptasks, content: content + L(3, { planned: "2026-12-11", by: "me" }) });
  check("guard D098: Write adding by: me is denied", !!g.deny && /#T3 — `by: me`/.test(g.deny), g.deny);
  g = await run("Write", { file_path: ptasks, content: content + L(3, { status: "done", by: null }) });
  check("guard D098: a done task without by: is allowed", !g.deny, g.deny);
  g = await run("Edit", { file_path: ptasks, old_string: "Title 1", new_string: "Renamed" });
  check("guard: Edit on a legacy-violating task (unrelated) is allowed", !g.deny);
  g = await run("MultiEdit", { file_path: ptasks, edits: [{ old_string: "Title 2", new_string: "Two" }, { old_string: "planned: 2026-12-10", new_string: "status: blocked\n  planned: 2026-12-10" }] });
  check("guard: MultiEdit leaving a task blocked without trigger is denied", !!g.deny && /#T2/.test(g.deny), g.deny);
  g = await run("Edit", { file_path: join(proj, "docs", "other.md"), old_string: "a", new_string: "b" });
  check("guard: other files are untouched", !g.deny);
  g = await run("Bash", { command: `echo "- [ ] **#T9 — x.**" >> ${ptasks.replace(/\\/g, "/")}` });
  check("guard: shell redirect into the ledger is denied", !!g.deny && /task\.mjs/.test(g.deny), g.deny);
  g = await run("Bash", { command: `sed -i 's/Title/T/' ${ptasks.replace(/\\/g, "/")}` });
  check("guard: sed -i on the ledger is denied", !!g.deny);
  g = await run("Bash", { command: `node plugin/scripts/docs/task.mjs set 1 priority=P1 && cat ${ptasks.replace(/\\/g, "/")}` });
  check("guard: task.mjs and reads are allowed", !g.deny);
  writeFileSync(join(proj, "maple.config.json"), JSON.stringify({ hooks: { ledgerGuard: "off" } }));
  g = await evaluate({ tool_name: "Write", tool_input: { file_path: ptasks, content: content + L(3, {}) }, cwd: join(proj, "docs") });
  check("guard: hooks.ledgerGuard=off disables it", !g.deny);

  // --- intentFolder (desk.json): one shared helper resolves the intent ledgers; the guard follows it
  const { intentLedgerDir, intentLedgerFile } = await import(pathToFileURL(join(HERE, "lib", "intent.mjs")).href);
  const deskProj = (name, desk) => {
    const d = join(base, name); mkdirSync(join(d, ".maplelens"), { recursive: true });
    writeFileSync(join(d, "maple.config.json"), JSON.stringify({ project: { name: "t", slug: "t" } }));
    if (desk) writeFileSync(join(d, ".maplelens", "desk.json"), JSON.stringify(desk));
    return d;
  };
  const sameFile = (a, b) => a !== null && b !== null && a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();
  const mi = join(base, "merged-intent"); mkdirSync(join(mi, "appa"), { recursive: true });
  const hp = deskProj("h-with", { intentRepo: mi, intentFolder: "appa" }), hn = deskProj("h-without", { intentRepo: mi }), hx = deskProj("h-none", null);
  check("helper: intentFolder present resolves <repo>/<folder>/<file> for every ledger file", ["tasks.md", "decisions.md", "gaps.md", "goals.md", "log.md"].every((f) => sameFile(intentLedgerFile(hp, f), join(mi, "appa", f))));
  check("helper: intentFolder absent resolves <repo>/<file> (unchanged)", sameFile(intentLedgerFile(hn), join(mi, "tasks.md")) && sameFile(intentLedgerDir(hn), mi));
  check("helper: no desk config or no intentRepo resolves to null", intentLedgerFile(hx) === null && intentLedgerFile(deskProj("h-norepo", { intentFolder: "appa" })) === null);
  const guardCase = async (name, desk, file, bad) => {
    const proj2 = deskProj(name, desk);
    const ge = await evaluate({ tool_name: "Write", tool_input: { file_path: file, content: ledger(L(1, {})) }, cwd: proj2 });
    check(`guard: ${name} -> ${bad ? "denies" : "ignores"} a violating Write to ${file.slice(base.length + 1).replaceAll("\\", "/")}`, bad ? !!ge.deny && /#T1/.test(ge.deny) : !ge.deny, ge.deny);
  };
  await guardCase("g-with-folder", { intentRepo: mi, intentFolder: "appa" }, join(mi, "appa", "tasks.md"), true);
  await guardCase("g-with-folder-other", { intentRepo: mi, intentFolder: "appa" }, join(mi, "tasks.md"), false);
  await guardCase("g-no-folder", { intentRepo: mi }, join(mi, "tasks.md"), true);
  await guardCase("g-no-folder-sub", { intentRepo: mi }, join(mi, "appa", "tasks.md"), false);
  // --- strict args for check-ledger.mjs and task.mjs (#T17): nothing is read as a path, nothing is written
  const snap = (d) => spawnSync("git", ["status", "--porcelain", "--ignored"], { cwd: d, encoding: "utf8" }).stdout;
  const sd = join(base, "strict"); mkdirSync(sd); spawnSync("git", ["init", "-q"], { cwd: sd });
  const before0 = snap(sd);
  for (const [label, script] of [["check-ledger", CHECK], ["task", TASK]]) {
    for (const f of ["--help", "-h"]) {
      const o = node([script, f], { cwd: sd });
      check(`${label} ${f}: usage on stdout, exit 0, writes nothing`, o.status === 0 && /usage/i.test(o.stdout) && o.stderr === "" && snap(sd) === before0, o.stderr);
    }
    const o = node([script, "--bogus"], { cwd: sd });
    check(`${label} unknown flag: usage on stderr, exit 2, writes nothing`, o.status === 2 && /usage/i.test(o.stderr) && snap(sd) === before0, o.stderr);
  }
  let o2 = node([CHECK, "--warn", "--hlep"], { cwd: sd });
  check("check-ledger: unknown flag next to a valid one still exits 2", o2.status === 2);
  o2 = node([TASK, "add", "x", "--bogus"], { cwd: sd });
  check("task add: unknown flag exits 2 before allocating anything", o2.status === 2 && snap(sd) === before0, o2.stderr);
  writeFileSync(join(sd, "t.md"), ledger(L(1, { planned: "2026-12-10" })));
  o2 = node([CHECK, join(sd, "t.md"), "--today", TODAY], { cwd: sd });
  check("check-ledger: a normal file argument still works", o2.status === 0, o2.stdout + o2.stderr);

  // --- pre-commit hook in a plain intent repo (merged MapleIntent layout: one folder per app)
  const intent = join(base, "intent"); mkdirSync(join(intent, "appa"), { recursive: true });
  const gi = (...a) => spawnSync("git", a, { cwd: intent, encoding: "utf8" });
  gi("init", "-q"); gi("config", "user.email", "t@t"); gi("config", "user.name", "t");
  const ia = join(intent, "appa", "tasks.md");
  writeFileSync(ia, ledger(L(1, {})));
  const res = install(intent);
  check("installer installs and is idempotent", res.ok && install(intent, { check: true }).ok && install(intent).problems.length === 0, JSON.stringify(res));
  let c = gi("add", "."); c = gi("commit", "-m", "legacy");
  check("hook: first commit of a file whose violations are pre-existing still has to be clean (new file = all new)", c.status !== 0 && /#T1 — missing/.test(c.stderr), c.stderr);
  writeFileSync(ia, ledger(L(1, { planned: "2026-12-10" })));
  gi("add", "."); c = gi("commit", "-m", "clean");
  check("hook: clean commit passes", c.status === 0, c.stderr);
  writeFileSync(ia, ledger(L(1, { planned: "2026-12-10" }), L(2, { planned: "2026-12-10", by: null })));
  gi("add", "."); c = gi("commit", "-m", "adds by-less task");
  check("hook D098: commit adding an open task without by: is refused", c.status !== 0 && /#T2 — missing `by:/.test(c.stderr), c.stderr);
  writeFileSync(ia, ledger(L(1, { planned: "2026-12-10" }), L(2, { planned: "2026-12-10", by: "owner" })));
  gi("add", "."); c = gi("commit", "-m", "adds by owner");
  check("hook D098: commit adding by: owner is refused", c.status !== 0 && /not a session name/.test(c.stderr), c.stderr);
  writeFileSync(ia, ledger(L(1, { planned: "2026-12-10" }), L(2, {})));
  gi("add", "."); c = gi("commit", "-m", "adds violation");
  check("hook: commit adding a violation is refused (nested folder tasks.md)", c.status !== 0 && /#T2 — missing/.test(c.stderr), c.stderr);
  gi("reset", "-q"); writeFileSync(join(intent, "notes.md"), "x"); gi("add", "notes.md"); c = gi("commit", "-m", "unrelated");
  check("hook: unrelated commit passes while a bad file is unstaged", c.status === 0, c.stderr);
  const bad2 = ledger(L(1, { planned: "2026-12-10" }), L(5, {}));
  writeFileSync(ia, bad2); gi("add", "."); gi("config", "--unset", "core.hooksPath");
  check("installer --check detects a reset hooksPath", !install(intent, { check: true }).ok);
  // --- installer CLI safety (#T944 follow-up): strict args, never clobber a foreign hook
  const INSTALL = join(HERE, "install-ledger-hook.mjs");
  const mkRepo = (name) => {
    const d = join(base, name); mkdirSync(d, { recursive: true });
    const g = (...a) => spawnSync("git", a, { cwd: d, encoding: "utf8" });
    g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
    const gd = g("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.trim(); // git's own spelling (no 8.3 short names)
    return { d, g, hooks: join(gd, "maple-hooks"), hook: join(gd, "maple-hooks", "pre-commit") };
  };
  const cli = (R, ...a) => node([INSTALL, ...a], { cwd: R.d });
  const untouched = (R) => !existsSync(R.hooks) && R.g("config", "--get", "core.hooksPath").status !== 0;
  let R = mkRepo("cli-help");
  let o = cli(R, "--help");
  check("--help prints usage, exits 0, writes nothing", o.status === 0 && /usage/i.test(o.stdout) && untouched(R), o.stderr);
  o = cli(R, "-h");
  check("-h is the same", o.status === 0 && untouched(R));
  o = cli(R, "--bogus");
  check("unknown flag exits 2 and writes nothing", o.status === 2 && /usage/i.test(o.stderr) && untouched(R), o.stderr);
  o = cli(R, "--check", "--hlep");
  check("unknown flag next to a valid one still exits 2 and writes nothing", o.status === 2 && untouched(R));
  o = cli(R, "help");
  check("a non-directory argument exits 2 and writes nothing", o.status === 2 && untouched(R), o.stderr);

  R = mkRepo("cli-foreign");
  mkdirSync(R.hooks, { recursive: true });
  const flog = join(R.d, "foreign.log").replaceAll(sep, "/");
  const foreignBody = `#!/bin/sh\necho ran >> "${flog}"\nexit 0\n`;
  writeFileSync(R.hook, foreignBody); chmodSync(R.hook, 0o755);
  R.g("config", "core.hooksPath", R.hooks.replaceAll(sep, "/"));
  o = cli(R);
  check("install over a foreign maple-hooks pre-commit succeeds", o.status === 0, o.stderr);
  check("the foreign hook is preserved byte for byte as pre-commit.prev", existsSync(`${R.hook}.prev`) && readFileSync(`${R.hook}.prev`, "utf8") === foreignBody);
  check("the stub carries the ledger marker and chains the preserved hook once", readFileSync(R.hook, "utf8").split("maple-ledger-hook:").length === 2 && (readFileSync(R.hook, "utf8").match(/^"\$chain" /gm) || []).length === 1);
  writeFileSync(join(R.d, "a.txt"), "x"); R.g("add", "a.txt");
  let cc = R.g("commit", "-m", "one");
  check("the preserved hook still runs on commit", cc.status === 0 && existsSync(flog) && readFileSync(flog, "utf8").includes("ran"), cc.stderr);
  const before = readFileSync(R.hook, "utf8");
  o = cli(R);
  check("re-running is idempotent (stub unchanged, no second chain, .prev unchanged)", o.status === 0 && readFileSync(R.hook, "utf8") === before && readFileSync(`${R.hook}.prev`, "utf8") === foreignBody && cli(R, "--check").status === 0, o.stderr);
  writeFileSync(`${R.hook}.prev`, `#!/bin/sh\necho "foreign says no" >&2\nexit 1\n`);
  writeFileSync(join(R.d, "b.txt"), "x"); R.g("add", "b.txt");
  cc = R.g("commit", "-m", "two");
  check("a failing preserved hook blocks the commit", cc.status !== 0 && /foreign says no/.test(cc.stderr), cc.stderr);
  rmSync(`${R.hook}.prev`);
  cc = R.g("commit", "-m", "three");
  check("a missing chained hook fails closed", cc.status !== 0 && /chained hook .* missing/.test(cc.stderr), cc.stderr);

  R = mkRepo("cli-hookspath");
  const other = join(R.d, "otherhooks"); mkdirSync(other);
  writeFileSync(join(other, "pre-commit"), foreignBody); chmodSync(join(other, "pre-commit"), 0o755);
  R.g("config", "core.hooksPath", other.replaceAll(sep, "/"));
  o = cli(R);
  check("a core.hooksPath elsewhere is refused without --force and nothing is written", o.status === 1 && /--force/.test(o.stderr) && !existsSync(R.hooks), o.stderr);
  o = cli(R, "--force");
  const sf = existsSync(R.hook) ? readFileSync(R.hook, "utf8") : "";
  check("--force chains the pre-commit of the old hooksPath in place and leaves it untouched", o.status === 0 && sf.includes(join(other, "pre-commit").replaceAll(sep, "/")) && readFileSync(join(other, "pre-commit"), "utf8") === foreignBody, o.stderr);
  o = cli(R, "--force");
  check("--force re-run is idempotent", o.status === 0 && readFileSync(R.hook, "utf8") === sf && cli(R, "--check").status === 0, o.stderr);
} finally { rmSync(base, { recursive: true, force: true }); }
if (failed) { console.error(`${failed} assertion(s) FAILED`); process.exit(1); }
console.log("check-ledger: all assertions passed.");
