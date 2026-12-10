#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTaskFields } from "./task-fields.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};
const eq = (name, actual, expected) => check(name, actual === expected, actual === expected ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);

const base = "- [ ] **#T100 — First.** body\n- [ ] **#T101 — Second.** body\n";
eq(
  "inserts into a bullet with no fields",
  setTaskFields(base, "#T100", { worktree: "agent/one" }),
  "- [ ] **#T100 — First.** body\n  worktree: agent/one\n- [ ] **#T101 — Second.** body\n",
);

eq(
  "replaces an existing field",
  setTaskFields("- [ ] **#T100 — First.** body\n  worktree: agent/old\n", "#T100", { worktree: "agent/new" }),
  "- [ ] **#T100 — First.** body\n  worktree: agent/new\n",
);

eq(
  "sets several fields in one call",
  setTaskFields("- [ ] **#T100 — First.** body\n  worktree: agent/one\n", "#T100", new Map([["landed", "2026-09-23 abc1234"], ["status", "review"]])),
  "- [ ] **#T100 — First.** body\n  worktree: agent/one\n  landed: 2026-09-23 abc1234\n  status: review\n",
);

const crlf = "- [ ] **#T100 — First.** body\r\n- [ ] **#T101 — Second.** body\r\n";
const crlfOut = setTaskFields(crlf, "#T100", { status: "review" });
check("preserves CRLF line endings", crlfOut.includes("\r\n") && !crlfOut.includes("body\n"));

eq("CRLF output content", crlfOut, "- [ ] **#T100 — First.** body\r\n  status: review\r\n- [ ] **#T101 — Second.** body\r\n");

const askBlock = (ind) => `- [ ] **#T100 — First.** body
  waits: owner — q
  ask:
${ind}- A — one
${ind}- B — two
`;
for (const ind of ["  ", "    "]) {
  const out = setTaskFields(askBlock(ind), "#T100", { status: "review" });
  check(`options at indent ${ind.length} are kept verbatim and a new field lands after them`, out === askBlock(ind) + "  status: review\n", JSON.stringify(out));
  check(`an existing field is replaced in place with options at indent ${ind.length}`, setTaskFields(askBlock(ind), "#T100", { waits: "owner — z" }) === askBlock(ind).replace("owner — q", "owner — z"));
}
const twoTasks = "- [ ] **#T100 — First.** body\n  status: todo\n- [ ] **#T101 — Second.** body\n  status: todo\n";
const touched = setTaskFields(twoTasks, "#T100", { status: "review" });
check("other tasks untouched", touched.includes("- [ ] **#T101 — Second.** body\n  status: todo\n"));

let threw = false;
try {
  setTaskFields(base, "#T999", { status: "review" });
} catch (err) {
  threw = /#T999.*not found/.test(String(err?.message || err));
}
check("unknown ref throws", threw);

eq("a ref without the # (as `maple-start --task T100` stores it) finds the task", setTaskFields(base, "T100", { status: "review" }), "- [ ] **#T100 — First.** body\n  status: review\n- [ ] **#T101 — Second.** body\n");
eq("a bare number finds the task", setTaskFields(base, "101", { status: "review" }), "- [ ] **#T100 — First.** body\n- [ ] **#T101 — Second.** body\n  status: review\n");
check("T10 does not match #T100", (() => { try { setTaskFields(base, "T10", { status: "review" }); return false; } catch { return true; } })());

const sb = mkdtempSync(join(tmpdir(), "maple-task-fields-"));
try {
  const tasks = join(sb, "absolute-tasks.md");
  writeFileSync(join(sb, "maple.config.json"), JSON.stringify({ docs: { tasks } }), "utf8");
  writeFileSync(tasks, "- [ ] **#T200 — CLI.** body\n", "utf8");
  const r = spawnSync(process.execPath, [join(HERE, "task-fields.mjs"), "--root", sb, "--task", "#T200", "--set", "worktree=agent/cli", "--set", "status=review"], { encoding: "utf8" });
  check("CLI exits zero with absolute docs.tasks", r.status === 0, r.status === 0 ? "" : `${r.stderr || r.stdout}`.trim());
  eq(
    "CLI round-trip rewrites tasks file",
    existsSync(tasks) ? readFileSync(tasks, "utf8") : "",
    "- [ ] **#T200 — CLI.** body\n  worktree: agent/cli\n  status: review\n",
  );
} finally {
  rmSync(sb, { recursive: true, force: true });
}
// #T26: a project whose ledger lives in a separate intent repo (docs.intentRepo + docs.intentFolder, or .maplelens/desk.json).
// maple-land / maple-start call this CLI with the ref as the session typed it (T26) and the main checkout as --root.
const sb2 = mkdtempSync(join(tmpdir(), "maple-task-fields-intent-"));
try {
  const ledger = "# Tasks\n\n## Inbox\n\n- [ ] **#T26 — Thing.** body\n  planned: 2026-12-11\n  by: pm\n- [ ] **#T27 — Other.** body\n";
  const mk = (name, config, deskJson) => {
    const app = join(sb2, name, "app");
    const intent = join(sb2, name, "intent", "myapp");
    mkdirSync(app, { recursive: true });
    mkdirSync(intent, { recursive: true });
    writeFileSync(join(app, "maple.config.json"), JSON.stringify(config), "utf8");
    if (deskJson) {
      mkdirSync(join(app, ".maplelens"));
      writeFileSync(join(app, ".maplelens", "desk.json"), JSON.stringify(deskJson), "utf8");
    }
    mkdirSync(join(app, "docs"));
    writeFileSync(join(app, "docs", "tasks.md"), "# Tasks\n\n- [ ] **#T1 — Stale in-repo copy.** body\n", "utf8");
    writeFileSync(join(intent, "tasks.md"), ledger, "utf8");
    return { app, file: join(intent, "tasks.md") };
  };
  const land = (app, ref) => spawnSync(process.execPath, [join(HERE, "task-fields.mjs"), "--root", app, "--task", ref, "--set", "landed=2026-12-10 abc1234", "--set", "status=review"], { encoding: "utf8" });
  for (const [label, ref] of [["#T26", "#T26"], ["T26 (no #)", "T26"]]) {
    const c = mk(`cfg-${ref.replace("#", "h")}`, { docs: { intentRepo: "../intent", intentFolder: "myapp" } });
    const x = land(c.app, ref);
    check(`config intentRepo + intentFolder, ref ${label}: exit 0`, x.status === 0, `${x.stderr}${x.stdout}`.trim());
    check(`config intentRepo, ref ${label}: the intent ledger got the fields`, readFileSync(c.file, "utf8").includes("  by: pm\n  landed: 2026-12-10 abc1234\n  status: review\n"));
    check(`config intentRepo, ref ${label}: the in-repo docs/tasks.md is untouched`, !readFileSync(join(c.app, "docs", "tasks.md"), "utf8").includes("landed:"));
  }
  const d = mk("desk", { docs: {} }, { intentRepo: "../intent", intentFolder: "myapp" });
  const y = land(d.app, "T26");
  check("desk.json intentRepo + intentFolder: exit 0 and the intent ledger updated", y.status === 0 && readFileSync(d.file, "utf8").includes("status: review"), `${y.stderr}${y.stdout}`.trim());
  const z = land(d.app, "T99");
  check("an unknown task still fails with the ledger message", z.status === 1 && /not found in tasks ledger/.test(z.stderr), z.stderr.trim());
} finally {
  rmSync(sb2, { recursive: true, force: true });
}


if (failed > 0) {
  console.error(`${failed} assertion(s) FAILED`);
  process.exit(1);
}
console.log("task-fields: all assertions passed.");
