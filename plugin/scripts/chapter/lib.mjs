// Shared plumbing for chapter-end support (docs/chapter-end.md): measuring a session's context size from its transcript,
// per-session trigger state, the PreCompact checkpoint location and the events log. The checkpoint and events live under
// the main checkout's .maple/ (the git common dir's parent, gitignored), so every worktree shares them; trigger state is in the OS temp dir. Plain node, no deps,
// never reads secrets or credentials. Every export is safe to call on garbage input (returns null / [] / defaults).
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

export const DEFAULT_THRESHOLD = 370_000; // tokens; auto-compact fires at 400K
export const AUTO_COMPACT_AT = 400_000;
export const TAIL_BYTES = 1024 * 1024; // how much of the transcript's end is parsed per measurement
export const SKIP_BELOW_BYTES = 300 * 1024; // a transcript this small cannot hold a 370K-token context (>= ~2.5 chars/token)
export const CHECKPOINT_DIR = ".maple/checkpoints";
export const EVENTS = ".maple/chapter-events.jsonl";
export const TRIGGER_TEXT = "Run /session-end now (chapter)";

/** Threshold in tokens: MAPLE_CHAPTER_THRESHOLD (positive integer) overrides the default. `vars` = the process environment. */
export function thresholdTokens(vars = process.env) {
  const v = Number(vars.MAPLE_CHAPTER_THRESHOLD);
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_THRESHOLD;
}

/** MAPLE_CHAPTER_DISABLE=1 turns the trigger hook off (the PreCompact checkpoint stays on). */
export const triggerDisabled = (vars = process.env) => vars.MAPLE_CHAPTER_DISABLE === "1";

const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

/** Context size implied by one assistant message's usage block (what the NEXT request starts from). */
export function usageTokens(u) {
  if (!u || typeof u !== "object") return 0;
  return num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens) + num(u.output_tokens);
}

/** Read up to `len` bytes ending at the end of the file. "" on any error. A partial first line is dropped. */
export function readTail(path, len = TAIL_BYTES) {
  let fd;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - len);
    const buf = Buffer.alloc(size - start);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    try { if (fd !== undefined) closeSync(fd); } catch { /* ignore */ }
  }
}

/** Read the first `len` bytes of the file. "" on any error. */
export function readHead(path, len = 16 * 1024) {
  let fd;
  try {
    const buf = Buffer.alloc(len);
    fd = openSync(path, "r");
    const n = readSync(fd, buf, 0, len, 0);
    return buf.toString("utf8", 0, n);
  } catch {
    return "";
  } finally {
    try { if (fd !== undefined) closeSync(fd); } catch { /* ignore */ }
  }
}

export function parseLines(text) {
  const rows = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object") rows.push(o);
    } catch { /* partial or bad line */ }
  }
  return rows;
}

const isBoundary = (r) => (r.type === "system" && r.subtype === "compact_boundary") || r.isCompactSummary === true;

/**
 * Context tokens at the end of the transcript: the usage of the LAST main-chain assistant message
 * (sidechain/subagent, synthetic and API-error messages are skipped). A compaction boundary after it makes the figure
 * unknown (null) until the next assistant message. `rows` are parsed transcript rows in file order.
 */
export function contextTokens(rows) {
  let tokens = null;
  for (const r of rows) {
    if (isBoundary(r)) { tokens = null; continue; }
    if (r.type !== "assistant" || r.isSidechain === true || r.isApiErrorMessage === true) continue;
    const m = r.message;
    if (!m || m.model === "<synthetic>") continue;
    const t = usageTokens(m.usage);
    if (t > 0) tokens = t;
  }
  return tokens;
}

/** Measure a transcript file. Returns { tokens, method }; tokens is null with method = why when there is no usable figure. */
export function measureTranscript(path) {
  if (typeof path !== "string" || !path) return { tokens: null, method: "no-transcript" };
  let size;
  try {
    size = statSync(path).size;
  } catch {
    return { tokens: null, method: "unreadable" };
  }
  if (size < SKIP_BELOW_BYTES) return { tokens: null, method: "small" };
  const tokens = contextTokens(parseLines(readTail(path)));
  return { tokens, method: tokens === null ? "no-usage" : "usage" };
}

const safe = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
/** Per-session trigger state lives in the OS temp dir (ephemeral by nature, and the per-tool-call path must never spawn git to find a root). */
export const defaultStateDir = () => resolve(tmpdir(), "maple-chapter");
export const statePath = (dir, sid) => resolve(dir, `${safe(sid)}.json`);
export const checkpointPath = (root, sid) => resolve(root, CHECKPOINT_DIR, `${safe(sid)}.md`);

/** Per-session trigger state { fired, firedAt, tokens }. */
export function readState(dir, sid) {
  try {
    const s = JSON.parse(readFileSync(statePath(dir, sid), "utf8"));
    return { fired: s.fired === true, firedAt: typeof s.firedAt === "string" ? s.firedAt : null, tokens: Number(s.tokens) || 0 };
  } catch {
    return { fired: false, firedAt: null, tokens: 0 };
  }
}

export function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export const writeState = (dir, sid, s) => atomicWrite(statePath(dir, sid), JSON.stringify(s));
export const resetState = (dir, sid) => writeState(dir, sid, { fired: false, firedAt: null, tokens: 0 });
