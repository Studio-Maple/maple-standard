#!/usr/bin/env node
// Owner-wait quality warnings (#T22): why:, ask:/steps:, and a closed task that still waits on the owner. Warnings only, never errors.
// Run: node plugin/scripts/docs/check-ledger-owner-wait.test.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkText } from "./check-ledger.mjs";

let failed = 0;
const check = (name, ok, detail = "") => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };
const TODAY = "2026-12-09";
const task = (id, { box = " ", status, why, ask, steps, waits = "owner — Deploy 1.4.2?" } = {}) => `- [${box}] **#T${id} — Title ${id}.** body
  planned: 2026-12-10
  by: pm-test
${status ? `  status: ${status}\n` : ""}${waits ? `  waits: ${waits}\n` : ""}${why ? `  why: ${why}\n` : ""}${ask ? `  ask:\n${ask.map((o) => `    - ${o}`).join("\n")}\n` : ""}${steps ? `  steps:\n${steps.map((s) => `    - ${s}`).join("\n")}\n` : ""}
`;
const run = (t) => checkText(`# Tasks\n\n${t}`, TODAY);
const good = ["Deploy now — ships tonight (recommended)", "Not yet — wait for Monday"];
const warns = (t) => run(t).warnings.map((w) => w.problem);

let r = run(task(1, { why: "Smoke tests passed.", ask: good }));
check("a proper owner wait (why + ask, recommended first) is clean", r.warnings.length === 0 && r.violations.length === 0, JSON.stringify(r));
check("steps: instead of ask: is clean", warns(task(2, { status: "blocked", why: "Needs a login.", steps: ["Open the console", "Click Approve"] })).length === 0);
check("an inline steps: value counts", warns(task(3, { why: "x", steps: null }).replace("  planned", "  steps: Click Approve in the console\n  planned")).length === 0);

let w = warns(task(4, { ask: good }));
check("owner wait without why: warns, says how to fix", w.length === 1 && /without a `why:`/.test(w[0]), JSON.stringify(w));
w = warns(task(5, { why: "x" }));
check("owner wait with neither ask: nor steps: warns", w.length === 1 && /`ask:`.*recommended answer first.*`steps:`/.test(w[0]), JSON.stringify(w));
w = warns(task(6, { why: "x", ask: ["Only one — option (recommended)"] }));
check("an ask: with one option does not satisfy the rule", w.length === 1 && /without an `ask:`/.test(w[0]), JSON.stringify(w));
check("missing why: and ask: gives two warnings", warns(task(7, {})).length === 2);
w = warns(task(8, { why: "x", ask: ["A — first", "B — second (recommended)"] }));
check("recommended option not first warns", w.length === 1 && /recommended option first/.test(w[0]), JSON.stringify(w));
check("no option marked recommended warns", warns(task(9, { why: "x", ask: ["A — first", "B — second"] })).length === 1);

for (const [label, t] of [["done status", task(10, { status: "done", why: "x", ask: good })], ["cancelled status", task(11, { status: "cancelled" })], ["archived status", task(12, { status: "archived" })], ["checked box", task(13, { box: "x" })]]) {
  r = run(t);
  check(`${label} with waits: owner warns once to remove it`, r.warnings.length === 1 && /remove the `waits:` line/.test(r.warnings[0].problem) && r.violations.length === 0, JSON.stringify(r));
}
check("closed task without an owner wait is silent", run(task(14, { status: "done", waits: null })).warnings.length === 0);
check("non-owner waits are not checked", warns(task(15, { waits: "session pm-app — review" })).length === 0 && warns(task(16, { waits: "event 2026-12-20 — vendor reply" })).length === 0);
check("warnings never become errors", run(task(17, {})).violations.length === 0);

check("warning names the exact fix command", /task\.mjs set 4 --ask "<question>" --option/.test(warns(task(4, { why: "x" }))[0]) && /task\.mjs set 4 why=/.test(warns(task(4, { ask: good }))[0]));
check("(recommended) right after the label counts as recommended", warns(task(18, { why: "x", ask: ["Keep the hold (recommended) — nothing built", "Lift the hold — build it"] })).length === 0);

// --- task.mjs set --ask/--option/--step writes the shape the lint accepts
const TASK = join(dirname(fileURLToPath(import.meta.url)), "task.mjs");
const dir = mkdtempSync(join(tmpdir(), "maple-ask-")), ledgerFile = join(dir, "tasks.md");
writeFileSync(join(dir, "maple.config.json"), JSON.stringify({ docs: { tasks: ledgerFile } }));
writeFileSync(ledgerFile, "# Tasks\n\n## Inbox\n\n- [ ] **#T1 — One.** body\n  planned: 2026-12-10\n  by: pm-test\n  status: blocked\n  waits: owner — old\n  why: because\n\n- [ ] **#T2 — Two.** body\n  planned: 2026-12-10\n  by: pm-test\n");
const set = (...a) => spawnSync(process.execPath, [TASK, "--root", dir, "set", ...a], { encoding: "utf8" });
const read = () => readFileSync(ledgerFile, "utf8");
let p = set("1", "--ask", "Deploy 1.4.2?", "--option", "Deploy now — ships tonight", "--option", "Not yet — wait for Monday");
let out = read();
check("set --ask writes waits + ask block, first option recommended", p.status === 0 && out.includes("  waits: owner — Deploy 1.4.2?\n") && out.includes("  ask:\n    - Deploy now — ships tonight (recommended)\n    - Not yet — wait for Monday\n\n- [ ] **#T2"), p.stderr + out);
const t1 = (text) => checkText(text, TODAY);
check("the written task is lint-clean (no errors, no warnings)", t1(out).violations.length === 0 && t1(out).warnings.length === 0, JSON.stringify(t1(out)));
p = set("1", "--ask", "Again?", "--option", "A — one (recommended)", "--option", "B — two");
out = read();
check("a second set replaces the block (no duplicates)", p.status === 0 && out.split("  ask:").length === 2 && !out.includes("Deploy now") && out.includes("    - A — one (recommended)\n    - B — two\n"), out);
p = set("2", "--step", "Open the console", "--step", "Click Approve", "why=Needs a login", "waits=owner — approve in console");
out = read();
check("set --step writes a steps: block alongside key=value", p.status === 0 && out.includes("  steps:\n    - Open the console\n    - Click Approve\n") && t1(out).warnings.length === 0, p.stderr + out);
const before = read(), q = set("2", "--ask", "Q?", "--option", "Only — one");
check("--ask with one option is refused and writes nothing", q.status === 1 && /2-4 --option/.test(q.stderr) && read() === before, q.stderr);
check("--option without --ask is refused", /needs --ask/.test(set("2", "--option", "A — b").stderr));

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
