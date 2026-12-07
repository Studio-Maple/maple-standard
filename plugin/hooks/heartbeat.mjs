#!/usr/bin/env node
// SessionStart + UserPromptSubmit + Stop + SessionEnd hook (BETA, opt-in) - "session heartbeat". A session that declared a role listed
// in `heartbeat.roles` (via /role -> scripts/heartbeat/role.mjs) POSTs a beat to a heartbeat monitor (MapleLens, cloud),
// at most once per `minIntervalSec`, so the owner is paged when a long-running PM / lead session goes dead.
//
// Inert unless maple.config.json (git toplevel of the hook's cwd) has a `heartbeat` block:
//   "heartbeat": { "url": "https://...", "credential": "<Credential Manager target>", "roles": ["pm","lead"],
//                  "minIntervalSec": 240, "events": ".maple/heartbeat-events.jsonl" }
// and this session_id has a role in .maple/session-roles.json (under the main checkout, shared by every worktree).
// The token is NEVER read here: the beat is sent by scripts/heartbeat/send.mjs run through the sanctioned wrapper
// `maple-secret run --env HEARTBEAT_TOKEN=<credential> -- node send.mjs` (payload on stdin). Hard 3 s budget.
// SessionEnd sends ONE final beat with event "bye" (a deliberate close: the receiver pauses the monitor, no page),
// bypassing the throttle and never warning. Output: nothing, except ONE systemMessage per session the 3rd consecutive failed send. Fail OPEN everywhere.
// Docs: docs/heartbeat.md.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLine } from "../scripts/reminders/store.mjs";
import { loadHeartbeat, readState, roleOf, writeState } from "../scripts/heartbeat/lib.mjs";

const SECRET = fileURLToPath(new URL("../scripts/secrets/maple-secret.mjs", import.meta.url));
const SEND = fileURLToPath(new URL("../scripts/heartbeat/send.mjs", import.meta.url));
export const BUDGET_MS = 3000;
export const WARN_AFTER = 3;
export const WARNING = "heartbeat (beta): can't reach the monitor";

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Default sender: maple-secret wrapper + send.mjs, payload on stdin. Returns { verdict, httpStatus }. Never throws. */
export function spawnSender(cfg, payload) {
  const r = spawnSync(
    process.execPath,
    [SECRET, "run", "--env", `HEARTBEAT_TOKEN=${cfg.credential}`, "--", process.execPath, SEND],
    { input: JSON.stringify({ url: cfg.url, payload }), encoding: "utf8", timeout: BUDGET_MS, windowsHide: true },
  );
  if (r.error) return { verdict: "failed", httpStatus: null }; // timeout (killed) or cannot start
  if (r.status === 2) return { verdict: "no-credential", httpStatus: null }; // maple-secret: credential target missing
  let httpStatus = null;
  try {
    httpStatus = JSON.parse(String(r.stdout).trim().split("\n").pop()).status ?? null;
  } catch {
    /* no status line */
  }
  return { verdict: r.status === 0 ? "sent" : "failed", httpStatus };
}

/** Core. Returns { out } (the hook JSON to print, or null). `deps`: now(), send(cfg, payload). */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const cfg = loadHeartbeat(cwd);
  if (!cfg) return { out: null }; // inert without opt-in
  const now = deps.now ? deps.now() : new Date();
  const sessionId = typeof input?.session_id === "string" && input.session_id ? input.session_id : null;
  const rec = roleOf(cfg.root, sessionId);
  const role = rec?.role ?? null;
  const label = rec?.label ?? null;
  const monitor = role ? slug([cfg.project, role, label || sessionId.slice(0, 8)].join("-")) : null;
  const ev = (verdict, httpStatus = null) => {
    try {
      appendLine(cfg.eventsPath, { ts: now.toISOString(), sessionId, role, monitor, verdict, httpStatus });
    } catch (e) {
      process.stderr.write(`heartbeat: could not write events (${e?.message ?? e})\n`);
    }
  };

  if (!role || !cfg.roles.includes(role)) {
    return { out: null };
  }
  const bye = input?.hook_event_name === "SessionEnd";
  const state = readState(cfg.root, sessionId);
  if (!bye && now.getTime() - state.lastAttempt < cfg.minIntervalMs) {
    ev("throttled");
    return { out: null };
  }
  state.lastAttempt = now.getTime(); // stamped on the attempt: failures are throttled too
  const payload = { monitor, sessionId, project: cfg.project, role, label, ts: now.toISOString(), event: bye ? "bye" : (input?.hook_event_name ?? null) };
  let res;
  try {
    res = (deps.send ?? spawnSender)(cfg, payload) ?? { verdict: "failed", httpStatus: null };
  } catch {
    res = { verdict: "failed", httpStatus: null };
  }
  let out = null;
  if (res.verdict === "sent") state.fails = 0;
  else if (res.verdict === "failed" && !bye) {
    state.fails += 1;
    if (state.fails >= WARN_AFTER && !state.warned) {
      state.warned = true;
      out = { systemMessage: WARNING };
    }
  }
  try {
    writeState(cfg.root, sessionId, state);
  } catch (e) {
    process.stderr.write(`heartbeat: could not write state (${e?.message ?? e})\n`);
  }
  ev(res.verdict, res.httpStatus ?? null);
  return { out };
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
      process.stderr.write(`heartbeat: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
