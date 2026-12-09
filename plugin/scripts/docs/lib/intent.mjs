// Shared resolution of an app's intent ledgers (tasks, decisions, gaps, goals, log). One order, used everywhere:
//   1. <root>/.maplelens/desk.json: `intentRepo` (relative to root, or absolute) plus optional `intentFolder`.
//   2. else <root>/maple.config.json: `docs.intentRepo` (relative to root, or absolute) plus optional `docs.intentFolder`.
//   3. else no intent repo: callers fall back to the maple.config.json `docs.*` paths, then the defaults (unchanged).
// With an intent repo the ledger files live in <intentRepo>/<intentFolder ?? "">/<file>. Under (1) <file> is the default
// name; under (2) it is the basename of the configured `docs.<key>` path, or the default. Node builtins only.
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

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
