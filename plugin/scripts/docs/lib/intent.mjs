// Shared resolution of an app's intent ledgers (tasks, decisions, gaps, goals, log). One order, used everywhere:
//   1. <root>/.maplelens/desk.json: `intentRepo` (relative to root, or absolute) plus optional `intentFolder`.
//   2. else <root>/maple.config.json: `docs.intentRepo` (relative to root, or absolute) plus optional `docs.intentFolder`.
//   3. else no intent repo: callers fall back to the maple.config.json `docs.*` paths, then the defaults (unchanged).
// With an intent repo the ledger files live in <intentRepo>/<intentFolder ?? "">/<file>. Under (1) <file> is the default
// name; under (2) it is the basename of the configured `docs.<key>` path, or the default. Node builtins only.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const LEDGER_FILES = ["tasks.md", "decisions.md", "gaps.md", "goals.md", "log.md"];
export const LEDGER_KEYS = ["tasks", "decisions", "gaps", "goals", "log"];

const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const str = (v) => (typeof v === "string" && v ? v : null);

/** The parsed desk config, or null when absent or unreadable. */
export function readDesk(root) { return readJson(resolve(root, ".maplelens", "desk.json")); }

/** The `docs` block of <root>/maple.config.json ({} when absent or unreadable). */
function readDocsConfig(root) {
  const docs = readJson(resolve(root, "maple.config.json"))?.docs;
  return docs && typeof docs === "object" ? docs : {};
}

/**
 * Where the intent ledgers live: { dir, source: "desk" | "config", names } or null without any intent config.
 * `names` maps a ledger key to a configured file name (config source only).
 */
export function resolveIntent(root, desk = readDesk(root)) {
  const deskRepo = str(desk?.intentRepo);
  if (deskRepo) return { dir: resolve(root, deskRepo, str(desk.intentFolder) ?? ""), source: "desk", names: {} };
  const docs = readDocsConfig(root);
  const repo = str(docs.intentRepo);
  if (!repo) return null;
  const names = {};
  for (const k of LEDGER_KEYS) if (str(docs[k])) names[k] = basename(docs[k].replace(/\\/g, "/"));
  return { dir: resolve(root, repo, str(docs.intentFolder) ?? ""), source: "config", names };
}

/** The directory holding the intent ledger files (<intentRepo>[/<intentFolder>]), or null without an intent config. */
export function intentLedgerDir(root, desk = readDesk(root)) { return resolveIntent(root, desk)?.dir ?? null; }

/** One ledger file by key (tasks, decisions, gaps, goals, log) in the intent repo, or null without an intent config. */
export function intentLedgerPath(root, key = "tasks", desk = readDesk(root)) {
  const intent = resolveIntent(root, desk);
  return intent ? resolve(intent.dir, intent.names[key] ?? `${key}.md`) : null;
}

/** One ledger file by default name (default tasks.md) in the intent repo, or null without an intent config. */
export function intentLedgerFile(root, name = "tasks.md", desk = readDesk(root)) {
  const key = name.replace(/\.md$/, "");
  if (LEDGER_KEYS.includes(key) && name === `${key}.md`) return intentLedgerPath(root, key, desk);
  const dir = intentLedgerDir(root, desk);
  return dir ? resolve(dir, name) : null;
}

const SESSION_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:local|session|cse|cc)_\S+)$/i;
const titleOf = (v) => str(v?.title) ?? str(v?.name);
const folderKey = (v) => String(v ?? "").replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "").toLowerCase();
const sameFolder = (a, b) => folderKey(a) === folderKey(b);

/**
 * The Claude Desktop title of a `local_<uuid>` session id, or null. Desktop keeps one metadata file per session at
 * <sessionsDir>/<account>/<org>/<id>.json with a `title` field; <sessionsDir> is $MAPLE_CLAUDE_SESSIONS_DIR, else
 * %APPDATA%/Claude/claude-code-sessions. Never throws.
 */
export function sessionTitleFromDesktop(id, env = process.env) {
  try {
    const dir = env.MAPLE_CLAUDE_SESSIONS_DIR || (env.APPDATA ? join(env.APPDATA, "Claude", "claude-code-sessions") : null);
    if (!dir || !/^[\w-]+$/.test(id)) return null;
    for (const a of readdirSync(dir, { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      for (const o of readdirSync(join(dir, a.name), { withFileTypes: true })) {
        if (!o.isDirectory()) continue;
        const meta = readJson(join(dir, a.name, o.name, `${id}.json`));
        if (str(meta?.title)) return meta.title;
      }
    }
  } catch { /* unreadable: keep the raw id */ }
  return null;
}

/**
 * The app's PM session name (the default `by:` of a new task, D098), or null. First hit wins:
 *   1. <root>/.maplelens/desk.json `floor.sources[]`: the entry whose `intentFolder` matches the resolved intent folder,
 *      else the one whose `app` matches `opts.app` (--app): its `pmSession`.
 *   2. desk.json `floor.pmSession` (a title string).
 *   3. desk.json top-level `pmSession` (older shapes: a name, an `{ id, title|name }` object, or an id with `pmSessionTitle` / `sessions`).
 *   4. <root>/maple.config.json `maplework.pmSession`.
 * A session id (`local_...`) is mapped to its Claude Desktop title (sessionTitleFromDesktop); unmapped, the raw id is kept.
 */
export function resolvePmSession(root, desk = readDesk(root), opts = {}) {
  const env = opts.env ?? process.env;
  const named = (v) => (SESSION_ID.test(v) ? sessionTitleFromDesktop(v, env) ?? v : v);
  const sources = Array.isArray(desk?.floor?.sources) ? desk.floor.sources.filter((s) => s && typeof s === "object") : [];
  const folder = str(desk?.intentFolder) ?? str(readJson(resolve(root, "maple.config.json"))?.docs?.intentFolder);
  const app = str(opts.app)?.toLowerCase();
  const hit = (folder && sources.find((s) => str(s.intentFolder) && sameFolder(s.intentFolder, folder))) || (app && sources.find((s) => String(s.app ?? "").toLowerCase() === app));
  if (str(hit?.pmSession)) return named(hit.pmSession);
  if (str(desk?.floor?.pmSession)) return named(desk.floor.pmSession);
  const raw = desk?.pmSession;
  if (raw && typeof raw === "object") {
    const name = titleOf(raw) ?? str(raw.id);
    if (name) return named(name);
  } else if (str(raw)) {
    if (!SESSION_ID.test(raw)) return raw;
    const list = Array.isArray(desk.sessions) ? desk.sessions : Object.entries(desk.sessions ?? {}).map(([id, v]) => (typeof v === "string" ? { id, title: v } : { id, ...v }));
    const known = list.find((s) => s?.id === raw);
    return str(desk.pmSessionTitle) ?? titleOf(known) ?? named(raw);
  }
  const cfg = str(readJson(resolve(root, "maple.config.json"))?.maplework?.pmSession);
  return cfg ? named(cfg) : null;
}
