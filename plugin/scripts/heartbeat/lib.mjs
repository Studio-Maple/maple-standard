// Shared plumbing for the session heartbeat beta (docs/heartbeat.md, D090): the opt-in `heartbeat` config block, the
// session-roles file and the per-session throttle state. Everything under the main checkout's .maple/ (the git
// common dir's parent) so every worktree shares it. Plain node, no deps, never reads secrets or credentials.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { git, mainRoot } from "../reminders/store.mjs";

export const ROLES = ["pm", "lead", "nested", "steward"];
export const DEFAULT_ROLES = ["pm", "lead"];
export const DEFAULT_INTERVAL_SEC = 240;
export const DEFAULT_EVENTS = ".maple/heartbeat-events.jsonl";
export const ROLES_FILE = ".maple/session-roles.json";
export const STATE_DIR = ".maple/heartbeat";

/** https only, or http for localhost. */
export function isAllowedUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

/** The opt-in `heartbeat` block, or null (= inert) without git, config, block, a usable url or a credential name. */
export function loadHeartbeat(cwd) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = mainRoot(cwd);
  if (!top || !root) return null;
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(join(top, "maple.config.json"), "utf8"));
  } catch {
    return null;
  }
  const h = cfg?.heartbeat;
  if (!h || typeof h !== "object" || !isAllowedUrl(h.url) || typeof h.credential !== "string" || !h.credential) return null;
  const roles = Array.isArray(h.roles) && h.roles.length && h.roles.every((r) => typeof r === "string") ? h.roles : DEFAULT_ROLES;
  const sec = Number.isFinite(h.minIntervalSec) && h.minIntervalSec > 0 ? h.minIntervalSec : DEFAULT_INTERVAL_SEC;
  const ev = typeof h.events === "string" && h.events.trim() ? h.events : DEFAULT_EVENTS;
  return {
    top,
    root,
    project: typeof cfg?.project?.slug === "string" && cfg.project.slug ? cfg.project.slug : "project",
    url: h.url,
    credential: h.credential,
    roles,
    minIntervalMs: sec * 1000,
    eventsPath: isAbsolute(ev) ? ev : resolve(root, ev),
  };
}

export const rolesPath = (root) => resolve(root, ROLES_FILE);

/** All role records (an array), [] when missing or unreadable. */
export function readRoles(root) {
  try {
    const v = JSON.parse(readFileSync(rolesPath(root), "utf8"));
    return Array.isArray(v) ? v.filter((r) => r && typeof r === "object") : [];
  } catch {
    return [];
  }
}

export const roleOf = (root, sessionId) => (sessionId ? readRoles(root).find((r) => r.sessionId === sessionId) ?? null : null);

/** Upsert the record for `sessionId` (overwrite). Atomic tmp + rename. */
export function setRole(root, rec) {
  const rows = readRoles(root).filter((r) => r.sessionId !== rec.sessionId);
  rows.push(rec);
  const path = rolesPath(root);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows, null, 2) + "\n");
  renameSync(tmp, path);
}

const safe = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
export const statePath = (root, sessionId) => resolve(root, STATE_DIR, `${safe(sessionId)}.json`);

/** Per-session throttle state { lastAttempt (ms), fails (consecutive), warned }. */
export function readState(root, sessionId) {
  try {
    const s = JSON.parse(readFileSync(statePath(root, sessionId), "utf8"));
    return { lastAttempt: Number(s.lastAttempt) || 0, fails: Number(s.fails) || 0, warned: s.warned === true };
  } catch {
    return { lastAttempt: 0, fails: 0, warned: false };
  }
}

export function writeState(root, sessionId, state) {
  const p = statePath(root, sessionId);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(state));
}
