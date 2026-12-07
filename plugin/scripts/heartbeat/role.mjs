#!/usr/bin/env node
// Declares this session's role for the heartbeat beta (docs/heartbeat.md, D090). The user-only /role command tells the
// session to run it; the model never hand-edits the JSON.
//   role.mjs set <pm|lead|nested|steward> [--name <label>] [--session <id>] [--cwd <dir>]
// Writes {sessionId, role, label, cwd, ts} (upsert by sessionId) to <main checkout>/.maple/session-roles.json, so every
// worktree shares one file. Session id: --session, else env CLAUDE_SESSION_ID. Exit 0 ok, 2 usage / outside git.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mainRoot } from "../reminders/store.mjs";
import { ROLES, setRole } from "./lib.mjs";

/** Returns { code, stdout, stderr }. */
export function main(argv, { now = new Date(), env = process.env } = {}) {
  const usage = `usage: role.mjs set <${ROLES.join("|")}> [--name <label>] [--session <id>] [--cwd <dir>]`;
  const err = (m) => ({ code: 2, stdout: "", stderr: `role: ${m}\n${usage}\n` });
  const [cmd, role, ...rest] = argv;
  if (cmd !== "set") return err("unknown command");
  if (!ROLES.includes(role)) return err(`role must be one of ${ROLES.join(", ")}`);
  const o = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!["--name", "--session", "--cwd"].includes(rest[i]) || rest[i + 1] === undefined) return err(`bad argument near "${rest[i]}"`);
    o[rest[i].slice(2)] = rest[i + 1];
  }
  const sessionId = (o.session || env.CLAUDE_SESSION_ID || "").trim();
  if (!sessionId) return err("no session id (pass --session or set CLAUDE_SESSION_ID)");
  const cwd = o.cwd ? resolve(o.cwd) : process.cwd();
  const root = mainRoot(cwd);
  if (!root) return { code: 2, stdout: "", stderr: "role: not inside a git repository\n" };
  const label = (o.name ?? "").trim() || null;
  setRole(root, { sessionId, role, label, cwd, ts: now.toISOString() });
  return { code: 0, stdout: `role set: ${role}${label ? ` (${label})` : ""} for session ${sessionId.slice(0, 8)}\n`, stderr: "" };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = main(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
