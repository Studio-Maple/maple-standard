#!/usr/bin/env node
// SessionStart + UserPromptSubmit hook (BETA, opt-in with the Stop hook's `proactivity` block): injects reminders that are
// due (open, due <= now) as additionalContext. Each delivery stamps deliveredAt; an undelivered-or-unacked reminder is
// re-delivered at most every 2 hours. Close one with `node plugin/scripts/reminders/cli.mjs done <id>`.
// Inert without `proactivity` in maple.config.json. Fail OPEN: any error -> stderr, exit 0, no output. Docs: docs/proactivity.md.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fmtLocal, loadProactivity, markDelivered, readRows, selectDeliverable } from "../scripts/reminders/store.mjs";

const CLI = fileURLToPath(new URL("../scripts/reminders/cli.mjs", import.meta.url));

/** Returns { out } with the hook JSON to print (or null). */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const pc = loadProactivity(cwd);
  if (!pc) return { out: null };
  const now = deps.now ? deps.now() : new Date();
  const due = selectDeliverable(readRows(pc.remindersPath), now);
  if (!due.length) return { out: null };
  const lines = due.map((r) => `- ${r.what} (from session ${r.sessionId ?? "unknown"}, due ${fmtLocal(Date.parse(r.due))} Asia/Jerusalem, id ${r.id})`);
  const ctx = `Due reminder(s):\n${lines.join("\n")}\nAct on it now or re-schedule with a new [remind: <when> | <what>]. To close or snooze: node "${CLI}" done <id> | snooze <id> "<when>".`;
  markDelivered(pc.remindersPath, due.map((r) => r.id), now);
  const eventName = input?.hook_event_name === "SessionStart" ? "SessionStart" : "UserPromptSubmit";
  return { out: { hookSpecificOutput: { hookEventName: eventName, additionalContext: ctx } } };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", () => {
    try {
      const { out } = run(JSON.parse(buf));
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    } catch (e) {
      process.stderr.write(`reminder-delivery: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
