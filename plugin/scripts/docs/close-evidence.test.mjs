#!/usr/bin/env node
// Close rule: `task.mjs done` / `set status=done` need `landed: <sha>` (ancestor of the target branch) or `evidence: none` + `why:`;
// ledger-guard enforces the text-level half. Fixtures are real git repos with a real history.
// Run: node plugin/scripts/docs/close-evidence.test.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkText } from "./check-ledger.mjs";
import { landedSha } from "./lib/close-evidence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TASK = join(HERE, "task.mjs");
const { evaluate } = await import(pathToFileURL(join(HERE, "..", "..", "hooks", "guard.mjs")).href);
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };
const base = realpathSync(mkdtempSync(join(tmpdir(), "maple-close-")));
const GENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8", env: GENV }); if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
const commit = (cwd, name) => { writeFileSync(join(cwd, name), name); git(cwd, "add", "."); git(cwd, "commit", "-q", "-m", name); return git(cwd, "rev-parse", "HEAD"); };
const task = (id, extra = "") => `- [ ] **#T${id} — Task ${id}.** body\n  planned: 2026-12-20\n  by: pm-test\n${extra}`;
const run = (args, env = {}) => spawnSync(process.execPath, [TASK, ...args], { encoding: "utf8", env: { ...process.env, ...env, MAPLE_ID_SHARED: "0" } });
try {
  // code repo: main (A) pushed to a bare origin; local-only commit D on main; branch feat (B) not on main; branch dev (C) off main
  const origin = join(base, "origin.git"); mkdirSync(origin); git(origin, "init", "-q", "--bare", "-b", "main");
  const repo = join(base, "code"); mkdirSync(repo); git(repo, "init", "-q", "-b", "main");
  const A = commit(repo, "a.txt"); git(repo, "remote", "add", "origin", origin); git(repo, "push", "-q", "origin", "main");
  git(repo, "checkout", "-q", "-b", "feat"); const B = commit(repo, "b.txt");
  git(repo, "checkout", "-q", "-b", "dev", "main"); const C = commit(repo, "c.txt");
  git(repo, "checkout", "-q", "main"); const D = commit(repo, "d.txt");
  const ledger = join(base, "tasks.md"); const reset = (body) => writeFileSync(ledger, `# Tasks\n\n## Inbox\n\n${body}`);
  const cfg = (extra = {}) => writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ docs: { tasks: ledger }, ...extra }));
  cfg();
  const text = () => readFileSync(ledger, "utf8");

  // 1+3. refusal names the missing field and the exact commands
  reset(task(1));
  let r = run(["--root", repo, "done", "1"]);
  check("done without evidence is refused, names the field and both commands", r.status === 1 && /missing `landed: <sha>`/.test(r.stderr) && /task\.mjs done T1 --landed <sha>/.test(r.stderr) && /task\.mjs done T1 --no-evidence --why/.test(r.stderr) && /status: done/.test(text()) === false, r.stderr);
  r = run(["--root", repo, "set", "1", "status=done"]);
  check("set status=done is refused the same way", r.status === 1 && /missing `landed: <sha>`/.test(r.stderr) && !/status: done/.test(text()), r.stderr);
  // 2. one-command close; ancestry
  r = run(["--root", repo, "done", "1", "--landed", A]);
  check("done --landed <sha on target> sets the field and closes in one command", r.status === 0 && new RegExp(`landed: ${A}`).test(text()) && /status: done/.test(text()) && /- \[x\] \*\*#T1/.test(text()), r.stderr);
  reset(task(2)); r = run(["--root", repo, "done", "2", "--landed", B]);
  check("a sha that is not an ancestor of the target is refused and nothing is written", r.status === 1 && /not an ancestor of/.test(r.stderr) && !/landed:/.test(text()), r.stderr);
  r = run(["--root", repo, "done", "2", "--landed", D]);
  check("local-only commit passes through the local branch fallback (no fetch, origin/main lacks it)", r.status === 0 && /status: done/.test(text()), r.stderr);
  reset(task(3)); r = run(["--root", repo, "done", "3", "--landed", "deadbeef1234"]);
  check("a sha git does not know: refused with 'git cannot find', never guessed", r.status === 1 && /git cannot find commit/.test(r.stderr) && !/landed:/.test(text()), r.stderr);
  reset(task(4)); r = run(["--root", repo, "done", "4", "--landed", "not-a-sha"]);
  check("--landed must look like a sha", r.status === 1 && /invalid --landed/.test(r.stderr));
  // set status=done with landed in the same call, and field-then-done with the land script's `<date> <short sha>` format
  reset(task(5)); r = run(["--root", repo, "set", "5", "status=done", `landed=${A}`]);
  check("set status=done landed=<sha> in one call passes", r.status === 0 && /status: done/.test(text()), r.stderr);
  reset(task(6, `  landed: 2026-12-10 ${A.slice(0, 7)}\n  status: review\n`)); r = run(["--root", repo, "done", "6"]);
  check("a land-written `landed: <date> <short sha>` lets a later plain done pass", r.status === 0 && /status: done/.test(text()), r.stderr);
  check("landedSha reads the sha out of both formats and rejects dates", landedSha(`2026-12-10 ${A.slice(0, 7)}`) === A.slice(0, 7) && landedSha(A) === A && landedSha("2026-12-10") === null && landedSha("") === null);
  // target branch: repo.devBranch
  reset(task(7)); r = run(["--root", repo, "done", "7", "--landed", C]);
  check("without repo.devBranch the target is the remote default (main): a dev-only commit is refused", r.status === 1 && /not an ancestor/.test(r.stderr), r.stderr);
  cfg({ repo: { devBranch: "dev" } }); r = run(["--root", repo, "done", "7", "--landed", C]);
  check("repo.devBranch is the target: the dev commit passes", r.status === 0, r.stderr);
  cfg();
  // evidence: none
  reset(task(8)); r = run(["--root", repo, "done", "8", "--no-evidence"]);
  check("--no-evidence without --why is refused", r.status === 1 && /needs --why/.test(r.stderr));
  r = run(["--root", repo, "done", "8", "--no-evidence", "--why", "Owner  process status:  decided to drop it."]);
  check("--no-evidence --why sets evidence: none + why: and closes", r.status === 0 && /evidence: none/.test(text()) && /why: Owner process status: decided to drop it\./.test(text()) && /status: done/.test(text()), r.stderr);
  check("a closed task has its box checked", text().includes("- [x] **#T8 "));
  r = run(["--root", repo, "set", "8", "status=open"]);
  check("reopen by set unchecks the box, so readers stop seeing it as closed", r.status === 0 && text().includes("- [ ] **#T8 ") && /status: open/.test(text()), r.stderr);
  reset(task(9, "  evidence: none\n")); r = run(["--root", repo, "done", "9"]);
  check("evidence: none without a why: line is refused, names why", r.status === 1 && /needs a `why:` line/.test(r.stderr), r.stderr);
  reset(task(10, "  evidence: none\n  why: research only\n")); r = run(["--root", repo, "done", "10"]);
  check("evidence: none + why: already on the task: plain done passes", r.status === 0, r.stderr);
  reset(task(11)); r = run(["--root", repo, "done", "11", "--landed", A, "--no-evidence", "--why", "x"]);
  check("--landed and --no-evidence together are refused", r.status === 1 && /either --landed/.test(r.stderr));
  r = run(["--help"]);
  check("--help documents the close rule", r.status === 0 && /--landed <sha>/.test(r.stdout) && /--no-evidence --why/.test(r.stdout));
  // 7. old closed tasks are not re-validated
  reset("- [x] **#T20 — Old box.** body\n\n" + task(21, "  status: done\n").replace("planned: 2026-12-20\n  ", ""));
  check("check-ledger does not error on old closed tasks without evidence", checkText(text(), "2026-12-10").violations.length === 0);
  r = run(["--root", repo, "set", "21", "priority=P2"]);
  check("editing a task that is already done is not re-checked", r.status === 0 && /priority: P2/.test(text()), r.stderr);
  r = run(["--root", repo, "done", "21"]);
  check("done on an already-done task is not re-checked", r.status === 0, r.stderr);

  // 4. intent repo: the ledger sits elsewhere, the ancestry check runs in the code repo (--root)
  const intent = join(base, "intent"); mkdirSync(intent); writeFileSync(join(intent, "tasks.md"), `# Tasks\n\n## Inbox\n\n${task(30)}${task(31)}`);
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ docs: { intentRepo: intent } }));
  r = run(["--root", repo, "done", "30", "--landed", A]);
  check("intent repo: ancestry is checked in the code repo and the intent ledger is written", r.status === 0 && /status: done/.test(readFileSync(join(intent, "tasks.md"), "utf8")), r.stderr);
  r = run(["--root", repo, "done", "31", "--landed", B]);
  check("intent repo: a sha not on the code repo's target is refused", r.status === 1 && /not an ancestor/.test(r.stderr), r.stderr);
  // --app with no code repo resolvable
  const proj = join(base, "noproj"); const state = join(proj, ".maplelens", "state"); mkdirSync(state, { recursive: true });
  const appLedger = join(base, "app-tasks.md"); const resetApp = (b) => writeFileSync(appLedger, `# Tasks\n\n## Inbox\n\n${b}`);
  writeFileSync(join(proj, "maple.config.json"), JSON.stringify({ docs: { tasks: appLedger } }));
  const desks = join(base, "desks.json"); writeFileSync(desks, JSON.stringify([{ tenant: "DemoApp", kind: "local", stateDir: state }]));
  const appEnv = { MAPLE_DESKS_JSON: desks };
  resetApp(task(40)); r = run(["--app", "DemoApp", "done", "40", "--landed", "abc1234"], appEnv);
  check("--app, no code repo: --landed is recorded as given with a one-line note that ancestry was not checked", r.status === 0 && /landed: abc1234/.test(readFileSync(appLedger, "utf8")) && /ancestry of abc1234 was not checked/.test(r.stdout) && r.stdout.trim().split("\n").length === 2, r.stdout + r.stderr);
  resetApp(task(41, "  landed: abc1234\n")); r = run(["--app", "DemoApp", "done", "41"], appEnv);
  check("--app, no code repo: a sha only in the field is refused (git cannot answer)", r.status === 1 && /git cannot answer/.test(r.stderr), r.stderr);
  r = run(["--root", proj, "done", "41", "--landed", "abc1234"]);
  check("--root (not --app) outside a git repo is refused, not accepted", r.status === 1 && /git cannot answer/.test(r.stderr), r.stderr);

  // 6. land writes landed: <date> <short sha> of the landed tip, never closes the task
  const land = readFileSync(join(HERE, "..", "agent-wt", "maple-land.sh"), "utf8");
  cfg();
  check("maple-land.sh sets landed= from the landed tip and status=review, not done", land.includes('--set "landed=$LANDED_VALUE"') && land.includes('LANDED_VALUE="$(date +%F) ${LANDED_SHA:0:7}"') && land.includes('--set "status=review"') && !land.includes("status=done"));
  reset(task(50, `  landed: 2026-12-10 ${D.slice(0, 7)}
  status: review
`)); r = run(["--root", repo, "done", "50"]);
  check("a task as land leaves it (landed tip + status review) closes with a plain done", r.status === 0 && /status: done/.test(text()), r.stderr);

  // 5. ledger-guard: text level only
  const g = join(base, "guard"); mkdirSync(join(g, "docs"), { recursive: true }); git(g, "init", "-q");
  writeFileSync(join(g, "maple.config.json"), JSON.stringify({ project: { name: "t", slug: "t" } }));
  const gl = join(g, "docs", "tasks.md"); const gtext = `# Tasks\n\n## Inbox\n\n${task(1)}\n${task(2, "  status: done\n")}`; writeFileSync(gl, gtext);
  const ev = (tool, input) => evaluate({ tool_name: tool, tool_input: input, cwd: g });
  let d = await ev("Edit", { file_path: gl, old_string: "**#T1 — Task 1.** body\n  planned: 2026-12-20\n", new_string: "**#T1 — Task 1.** body\n  status: done\n  planned: 2026-12-20\n" });
  check("guard: Edit flipping a task to done without evidence is refused with the same message", !!d.deny && /missing `landed: <sha>`/.test(d.deny) && /task\.mjs done T1 --landed <sha>/.test(d.deny), d.deny);
  d = await ev("Edit", { file_path: gl, old_string: "**#T1 — Task 1.** body\n  planned: 2026-12-20\n", new_string: "**#T1 — Task 1.** body\n  status: done\n  landed: abc1234\n  planned: 2026-12-20\n" });
  check("guard: the same flip with landed: <sha> is allowed (no git check at text level)", !d.deny, d.deny);
  d = await ev("Edit", { file_path: gl, old_string: "**#T1 — Task 1.** body\n  planned: 2026-12-20\n", new_string: "**#T1 — Task 1.** body\n  status: done\n  evidence: none\n  why: decided\n  planned: 2026-12-20\n" });
  check("guard: evidence: none + why: is allowed", !d.deny, d.deny);
  d = await ev("Edit", { file_path: gl, old_string: "**#T1 — Task 1.** body\n  planned: 2026-12-20\n", new_string: "**#T1 — Task 1.** body\n  status: done\n  evidence: none\n  planned: 2026-12-20\n" });
  check("guard: evidence: none without why: is refused", !!d.deny && /needs a `why:` line/.test(d.deny), d.deny);
  d = await ev("Edit", { file_path: gl, old_string: "- [ ] **#T1 —", new_string: "- [x] **#T1 —" });
  check("guard: ticking the box counts as closing", !!d.deny && /#T1/.test(d.deny), d.deny);
  d = await ev("Edit", { file_path: gl, old_string: "Task 2.", new_string: "Task two." });
  check("guard: a task that was already done is never re-checked", !d.deny, d.deny);
  d = await ev("Write", { file_path: gl, content: gtext.replace("planned: 2026-12-20\n  by: pm-test\n- [ ]", "planned: 2026-12-20\n  by: pm-test\n  status: cancelled\n- [ ]") });
  check("guard: cancelling needs no evidence", !d.deny, d.deny);
} finally { rmSync(base, { recursive: true, force: true }); }
if (failed) { console.error(`${failed} assertion(s) FAILED`); process.exit(1); }
console.log("close-evidence: all assertions passed.");
