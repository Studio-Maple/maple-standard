// claimed-green-ledger.mjs - lets the plugin's predeploy gate (run.mjs) record itself in the claimed-green
// ledger (docs/claimed-green.md). Opt-in: only when maple.config.json has `claimedGreen` whose `gates` include
// "predeploy". Appends {gate, head, exit, ts, logPath, cwd} to the configured ledger after a FULL gate run.
// Never changes the exit code or the output; any error is logged to stderr and ignored. Imports no project code.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { findProjectRoot, git, headSha, loadMapleConfig, nowIso } from "./lib.mjs";
import { reportPath } from "./state.mjs";

export const GATE_NAME = "predeploy";
const DEFAULT_LEDGER = ".maple/gate-runs.jsonl";
const NOT_A_GATE_RUN = new Set(["prune", "doctor", "preflight", "blockers"]);

/**
 * @param {string[]} argv run.mjs arguments
 * @param {number} exit the exit code main() returned
 * @param {{cwd?: string}} [opts]
 * @returns {object|null} the row written, or null (nothing to record / failed)
 */
export function recordGateRun(argv, exit, opts = {}) {
  try {
    if (NOT_A_GATE_RUN.has(argv[0])) return null;
    // Only a FULL gate run on a clean tree can say "predeploy is green": not a list, a live scan, a subset or a dirty run.
    if (["--list", "--live", "--check", "--allow-dirty", "--rebaseline-image-debt"].some((f) => argv.includes(f))) return null;
    const cwd = opts.cwd ?? process.cwd();
    const i = argv.indexOf("--root");
    const root = i >= 0 && argv[i + 1] ? resolve(argv[i + 1]) : findProjectRoot(cwd);
    if (!root) return null;
    const cfg = loadMapleConfig(root)?.claimedGreen;
    if (!cfg || !Array.isArray(cfg.gates) || !cfg.gates.includes(GATE_NAME)) return null;
    const head = headSha(root);
    if (!head) return null;
    const top = git(root, ["rev-parse", "--show-toplevel"]) || root;
    const rel = typeof cfg.ledger === "string" && cfg.ledger.trim() ? cfg.ledger : DEFAULT_LEDGER;
    const ledger = isAbsolute(rel) ? rel : resolve(top, rel);
    const report = reportPath(root, head);
    const row = { gate: GATE_NAME, head, exit, ts: nowIso(), logPath: existsSync(report) ? report : null, cwd: root };
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, JSON.stringify(row) + "\n");
    return row;
  } catch (e) {
    process.stderr.write(`claimed-green: could not record the predeploy run (${e?.message ?? e})\n`);
    return null;
  }
}
