// Shared resolution of the intent repo's ledger files from <root>/.maplelens/desk.json.
// desk.json names `intentRepo` (a path, relative to the project root or absolute) and, when one intent repo holds
// every app (a folder per app), an optional `intentFolder`: the ledger files live in <intentRepo>/<intentFolder>/.
// With no `intentFolder` the files sit at the intent repo's top level (unchanged behaviour). Node builtins only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const LEDGER_FILES = ["tasks.md", "decisions.md", "gaps.md", "goals.md", "log.md"];

/** The parsed desk config, or null when absent or unreadable. */
export function readDesk(root) {
  try { return JSON.parse(readFileSync(resolve(root, ".maplelens", "desk.json"), "utf8")); } catch { return null; }
}

const str = (v) => (typeof v === "string" && v ? v : null);

/** The directory holding the intent ledger files (<intentRepo>[/<intentFolder>]), or null without an intentRepo. */
export function intentLedgerDir(root, desk = readDesk(root)) {
  const repo = str(desk?.intentRepo);
  return repo ? resolve(root, repo, str(desk.intentFolder) ?? "") : null;
}

/** One ledger file (default tasks.md) in the intent repo, or null without an intentRepo. */
export function intentLedgerFile(root, name = "tasks.md", desk = readDesk(root)) {
  const dir = intentLedgerDir(root, desk);
  return dir ? resolve(dir, name) : null;
}
