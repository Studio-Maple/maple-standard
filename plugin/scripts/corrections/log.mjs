#!/usr/bin/env node
// Corrections helper for /repeated and /syscheck (proactivity beta, docs/proactivity.md). The model never hand-edits
// the JSONL. The file is <main checkout>/.maple/corrections.jsonl (git common dir's parent, shared by all worktrees).
//
//   add:     log.mjs --kind repeated|syscheck --problem "<text>" --suggested "<check: type, tier, location, assertion, proof>" [--session <id>] [--cwd <dir>]
//            appends {id, ts, sessionId, kind, problem, suggestedCheck, status:"suggested"}, prints the id.
//   candidate: log.mjs --kind candidate|review --problem "<text>" --example "<bad code or text>" --fix "<one-line fix>" [--seen <n>] [--suggested "<check>"]
//   list:    log.mjs --list true [--status suggested|built|rejected] [--kind <kind>]   one JSON row per line
//   update:  log.mjs --status built|rejected [--check <path of the built check>] [--id <id>] [--session <id>] [--cwd <dir>]
//            run AFTER the owner decided. Targets --id, else the newest "suggested" row of --session, else the newest overall.
// Exit 0 ok, 1 no matching row, 2 usage / outside git.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLine, correctionsPath, newId, readRows, updateRows } from "../reminders/store.mjs";

export const KINDS = ["repeated", "syscheck", "candidate", "review"];
// candidate / review rows feed the correction-to-lint loop (D099, docs/correction-to-lint.md): a correction seen twice, with the bad example and the one-line fix.
export const CANDIDATE_KINDS = ["candidate", "review"];
export const STATUSES = ["built", "rejected"];

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) return { error: `unexpected argument: ${a}` };
    const k = a.slice(2);
    const v = argv[++i];
    if (v === undefined) return { error: `--${k} needs a value` };
    o[k] = v;
  }
  return { o };
}

/** Returns { code, stdout, stderr }. */
export function main(argv, { now = new Date(), env = process.env } = {}) {
  const { o, error } = parseArgs(argv);
  if (error) return { code: 2, stdout: "", stderr: `corrections: ${error}\n` };
  const path = correctionsPath(o.cwd ? resolve(o.cwd) : process.cwd());
  if (!path) return { code: 2, stdout: "", stderr: "corrections: not inside a git repository\n" };
  const session = o.session || env.CLAUDE_SESSION_ID || null;

  if (o.list !== undefined) {
    const rows = readRows(path).filter((r) => (!o.status || r.status === o.status) && (!o.kind || r.kind === o.kind));
    return { code: 0, stdout: rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""), stderr: "" };
  }

  if (o.status !== undefined) {
    if (!STATUSES.includes(o.status)) return { code: 2, stdout: "", stderr: `corrections: --status must be ${STATUSES.join("|")}\n` };
    if (o.status === "built" && !o.check) return { code: 2, stdout: "", stderr: "corrections: --status built needs --check <path>\n" };
    let hit = null;
    updateRows(path, (rows) => {
      const pick = o.id
        ? rows.find((r) => r.id === o.id)
        : [...rows].reverse().find((r) => r.status === "suggested" && (!session || r.sessionId === session)) ?? [...rows].reverse().find((r) => r.status === "suggested");
      if (!pick) return rows;
      pick.status = o.status;
      if (o.check) pick.check = o.check;
      pick.updatedAt = now.toISOString();
      hit = pick;
      return rows;
    });
    if (!hit) return { code: 1, stdout: "", stderr: "corrections: no matching suggested row\n" };
    return { code: 0, stdout: `${hit.id} ${hit.status}${hit.check ? ` ${hit.check}` : ""}\n`, stderr: "" };
  }

  if (!KINDS.includes(o.kind)) return { code: 2, stdout: "", stderr: `corrections: --kind must be ${KINDS.join("|")}\n` };
  const isCand = CANDIDATE_KINDS.includes(o.kind);
  if (isCand && (!o.problem?.trim() || !o.example?.trim() || !o.fix?.trim())) return { code: 2, stdout: "", stderr: "corrections: a candidate needs --problem, --example and --fix (the one-line fix the rule message will carry)\n" };
  if (!isCand && (!o.problem?.trim() || !o.suggested?.trim())) return { code: 2, stdout: "", stderr: "corrections: --problem and --suggested are required\n" };
  const row = { id: newId("c"), ts: now.toISOString(), sessionId: session, kind: o.kind, problem: o.problem.trim(), suggestedCheck: (o.suggested ?? "lint/gate rule (scripts/rules/new-rule.mjs)").trim(), status: "suggested" };
  if (isCand) Object.assign(row, { example: o.example.trim(), fix: o.fix.trim(), seen: Number(o.seen) || 2 });
  appendLine(path, row);
  return { code: 0, stdout: `${row.id}\n`, stderr: "" };
}


if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  let r;
  try {
    r = main(process.argv.slice(2));
  } catch (e) {
    r = { code: 1, stdout: "", stderr: `corrections: ${e?.message ?? e}\n` };
  }
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
