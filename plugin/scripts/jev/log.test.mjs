#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logDecision, readDecisions } from "./log.mjs";

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};

const sandbox = mkdtempSync(join(tmpdir(), "jev-log-"));
try {
  check("reads empty before anything is logged", readDecisions(sandbox).length === 0);

  logDecision(sandbox, { kind: "route", executor: "sonnet", source: "fallback" });
  logDecision(sandbox, { kind: "route", executor: "opus", source: "jev", confidence: 0.9 });

  const records = readDecisions(sandbox);
  check("logs both records", records.length === 2, `got ${records.length}`);
  check("stamps a timestamp", typeof records[0].ts === "string" && records[0].ts.length > 0);
  check("preserves fields", records[1].executor === "opus" && records[1].confidence === 0.9);

  check("outside git: no .gitignore is written", !existsSync(join(sandbox, ".gitignore")));

  // In a git checkout the log lives at the TOP level, whatever sub-folder the caller ran from,
  // and no .gitignore is ever written in a sub-folder (that dirtied main checkouts).
  const repo = join(sandbox, "repo");
  const sub = join(repo, "runner", "src");
  mkdirSync(sub, { recursive: true });
  const g = (...a) => spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q");
  logDecision(sub, { kind: "route", executor: "sonnet" });
  check("sub-folder call: log is at the top level", existsSync(join(repo, ".maple", "jev-decisions.jsonl")));
  check("sub-folder call: nothing is written in the sub-folder", !existsSync(join(sub, ".gitignore")) && !existsSync(join(sub, ".maple")));
  check("top-level .gitignore gets .maple/ when git did not ignore it", readFileSync(join(repo, ".gitignore"), "utf8").includes(".maple/"));
  check("readDecisions from the sub-folder finds it", readDecisions(sub).length === 1);
  check("git status shows only the .gitignore", g("status", "--porcelain").stdout.trim() === "?? .gitignore");

  const repo2 = join(sandbox, "repo2");
  mkdirSync(join(repo2, "app", "src"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo2 });
  writeFileSync(join(repo2, ".gitignore"), ".maple/\n");
  const before = readFileSync(join(repo2, ".gitignore"), "utf8");
  logDecision(join(repo2, "app", "src"), { kind: "route", executor: "sonnet" });
  check("already ignored: .gitignore is left alone, none added below", readFileSync(join(repo2, ".gitignore"), "utf8") === before && !existsSync(join(repo2, "app", "src", ".gitignore")) && !existsSync(join(repo2, "app", ".gitignore")));

  // Never throws even with a garbage line in the file.
  const path = join(sandbox, ".maple", "jev-decisions.jsonl");
  const original = readFileSync(path, "utf8");
  appendFileSync(path, "not json\n");
  const withGarbage = readDecisions(sandbox);
  check("skips unparseable lines instead of throwing", withGarbage.length === 2, `got ${withGarbage.length}`);
  void original;
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failed > 0) {
  console.error(`${failed} check(s) FAILED`);
  process.exit(1);
}
console.log("All log.mjs checks passed.");
