#!/usr/bin/env node
// Reminders CLI (proactivity beta, docs/proactivity.md):  list [--all] | done <id> | snooze <id> "<when>".
// <when> = ISO with offset/Z, or "YYYY-MM-DD HH:MM" / "YYYY-MM-DD" in Asia/Jerusalem. Uses the project's
// `proactivity.reminders` path if configured, else .maple/reminders.jsonl in the main checkout. Exit 0 ok, 1 not found, 2 usage.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fmtLocal, loadProactivity, parseDue, readRows, resolveId, updateRows } from "./store.mjs";

/** Pure-ish entry: returns { code, stdout, stderr }. */
export function main(argv, { cwd = process.cwd(), now = new Date() } = {}) {
  const [cmd, ...rest] = argv;
  const pc = loadProactivity(cwd, { force: true });
  if (!pc) return { code: 2, stdout: "", stderr: "reminders: not inside a git repository\n" };
  const path = pc.remindersPath;
  if (cmd === "list") {
    const all = rest.includes("--all");
    const rows = readRows(path).filter((r) => all || r.status === "open");
    const lines = rows.map((r) => `${r.id}\t${r.status}\tdue ${fmtLocal(Date.parse(r.due))}\t${r.what}${r.deliveredAt ? `\t(delivered ${r.deliveredAt})` : ""}`);
    return { code: 0, stdout: lines.length ? lines.join("\n") + "\n" : "no reminders\n", stderr: "" };
  }
  if ((cmd === "done" && rest.length === 1) || (cmd === "snooze" && rest.length === 2)) {
    const when = cmd === "snooze" ? parseDue(rest[1]) : 0;
    if (Number.isNaN(when)) return { code: 2, stdout: "", stderr: `reminders: cannot parse time '${rest[1]}'\n` };
    let found = null;
    updateRows(path, (rows) => {
      const r = resolveId(rows, rest[0]);
      if (!r) return rows;
      found = r;
      if (cmd === "done") {
        r.status = "done";
        r.doneAt = now.toISOString();
      } else {
        r.status = "open";
        r.due = new Date(when).toISOString();
        r.snoozedAt = now.toISOString();
        delete r.deliveredAt;
      }
      return rows;
    });
    if (!found) return { code: 1, stdout: "", stderr: `reminders: no reminder matches '${rest[0]}'\n` };
    return { code: 0, stdout: cmd === "done" ? `done ${found.id}\n` : `snoozed ${found.id} until ${fmtLocal(when)} Asia/Jerusalem\n`, stderr: "" };
  }
  return { code: 2, stdout: "", stderr: 'usage: cli.mjs list [--all] | done <id> | snooze <id> "<when>"\n' };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = main(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
