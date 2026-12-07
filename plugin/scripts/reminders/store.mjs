// Shared plumbing for the proactivity beta (docs/proactivity.md, D089): where the shared files live (the git COMMON
// dir's parent = the main checkout, so every worktree sees the same reminders / corrections), the reminders store,
// due-date parsing (Asia/Jerusalem by default) and the delivery throttle. Plain node, no deps, never reads secrets.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const DEFAULT_REMINDERS = ".maple/reminders.jsonl";
export const DEFAULT_EVENTS = ".maple/proactivity-events.jsonl";
export const DEFAULT_CORRECTIONS = ".maple/corrections.jsonl";
export const TZ = "Asia/Jerusalem";
export const REDELIVER_MS = 2 * 60 * 60 * 1000;

export const git = (cwd, args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : "";
};

/** Parent of the git common dir = the main checkout, identical from every worktree. "" outside a git repo. */
export function mainRoot(cwd) {
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common) return dirname(resolve(common));
  const rel = git(cwd, ["rev-parse", "--git-common-dir"]);
  return rel ? dirname(resolve(cwd, rel)) : "";
}

const resolveIn = (base, p, dflt) => (typeof p === "string" && p.trim() ? (isAbsolute(p) ? p : resolve(base, p)) : resolve(base, dflt));

/** The shared corrections file for the repo containing `cwd` (or "" outside git). */
export function correctionsPath(cwd) {
  const root = mainRoot(cwd);
  return root ? resolve(root, DEFAULT_CORRECTIONS) : "";
}

/**
 * Load the opt-in `proactivity` block. Returns null (= inert) without git, without maple.config.json at the toplevel
 * of `cwd`, or without a `proactivity` object. With `{ force: true }` (the CLI) a missing block still yields defaults.
 */
export function loadProactivity(cwd, { force = false } = {}) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = mainRoot(cwd);
  if (!top || !root) return null;
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(join(top, "maple.config.json"), "utf8")) ?? {};
  } catch {
    if (!force) return null;
  }
  const p = cfg?.proactivity;
  if (!p || typeof p !== "object") {
    if (!force) return null;
    return { top, root, mode: "warn", remindersPath: resolve(root, DEFAULT_REMINDERS), eventsPath: resolve(root, DEFAULT_EVENTS), board: null };
  }
  return {
    top,
    root,
    mode: p.mode === "block" ? "block" : "warn",
    remindersPath: resolveIn(root, p.reminders, DEFAULT_REMINDERS),
    eventsPath: resolveIn(root, p.events, DEFAULT_EVENTS),
    board: p.board && typeof p.board === "object" ? p.board : null,
  };
}

export function parseJsonl(raw) {
  const rows = [];
  for (const line of String(raw).split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object") rows.push(o);
    } catch {
      /* skip bad line */
    }
  }
  return rows;
}

export const readRows = (path) => {
  try {
    return parseJsonl(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
};

export function appendLine(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(obj) + "\n");
}

/** Rewrite a JSONL file atomically (tmp + rename) under a best-effort lock. */
export function writeRows(path, rows) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
  renameSync(tmp, path);
}

/** Read-modify-write a JSONL file. `fn(rows)` mutates/returns rows. Lock is best effort (stale after 5s, gives up after 1s). */
export function updateRows(path, fn) {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  let held = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 1000) {
    try {
      mkdirSync(lock);
      held = true;
      break;
    } catch {
      try {
        if (Date.now() - statMtime(lock) > 5000) rmSync(lock, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      const until = Date.now() + 25;
      while (Date.now() < until) { /* short spin */ }
    }
  }
  try {
    const rows = readRows(path);
    const out = fn(rows) ?? rows;
    writeRows(path, out);
    return out;
  } finally {
    if (held) rmSync(lock, { recursive: true, force: true });
  }
}
const statMtime = (p) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return Date.now();
  }
};

// ---- time -------------------------------------------------------------------------------------------------------
function tzOffsetMs(utcMs, tz) {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Parse a reminder due time to epoch ms (NaN when invalid). Accepts ISO with an explicit offset or Z, or a wall-clock
 * time in Asia/Jerusalem: "YYYY-MM-DD HH:MM", "YYYY-MM-DDTHH:MM[:SS]", or "YYYY-MM-DD" (= 09:00 Jerusalem).
 */
export function parseDue(input, tz = TZ) {
  const s = String(input ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s.replace(" ", "T").replace(/\s+/g, ""));
    return Number.isNaN(t) ? NaN : t;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return NaN;
  const [y, mo, d, h = 9, mi = 0, sec = 0] = m.slice(1).map((x) => (x === undefined ? undefined : Number(x)));
  const guess = Date.UTC(y, mo - 1, d, h ?? 9, mi ?? 0, sec ?? 0);
  const chk = new Date(guess);
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d || (h ?? 9) > 23 || (mi ?? 0) > 59) return NaN;
  const off = tzOffsetMs(guess, tz);
  let t = guess - off;
  const off2 = tzOffsetMs(t, tz);
  if (off2 !== off) t = guess - off2;
  return t;
}

export const fmtLocal = (ms, tz = TZ) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

// ---- reminders ----------------------------------------------------------------------------------------------------
export const newId = (prefix) => `${prefix}-${randomBytes(4).toString("hex")}`;

/** Add a reminder unless an OPEN one with the same what + due exists. Returns { reminder, created }. */
export function addReminder(path, { sessionId, cwd, dueMs, what, now = new Date() }) {
  const due = new Date(dueMs).toISOString();
  let result = null;
  updateRows(path, (rows) => {
    const dup = rows.find((r) => r.status === "open" && r.what === what && r.due === due);
    if (dup) {
      result = { reminder: dup, created: false };
      return rows;
    }
    const reminder = { id: newId("r"), ts: now.toISOString(), sessionId: sessionId ?? null, cwd: cwd ?? null, due, what, status: "open" };
    rows.push(reminder);
    result = { reminder, created: true };
    return rows;
  });
  return result;
}

/** Open reminders that are due and not delivered within the last 2 hours. */
export function selectDeliverable(rows, now = new Date()) {
  const n = now.getTime();
  return rows.filter((r) => {
    if (r.status !== "open") return false;
    const due = Date.parse(r.due);
    if (Number.isNaN(due) || due > n) return false;
    const delivered = Date.parse(r.deliveredAt);
    return Number.isNaN(delivered) || n - delivered >= REDELIVER_MS;
  });
}

/** Stamp deliveredAt on the given reminder ids. */
export function markDelivered(path, ids, now = new Date()) {
  const set = new Set(ids);
  updateRows(path, (rows) => {
    for (const r of rows) if (set.has(r.id)) r.deliveredAt = now.toISOString();
    return rows;
  });
}

export function resolveId(rows, idOrPrefix) {
  const exact = rows.find((r) => r.id === idOrPrefix);
  if (exact) return exact;
  const hits = rows.filter((r) => typeof r.id === "string" && r.id.startsWith(idOrPrefix));
  return hits.length === 1 ? hits[0] : null;
}
