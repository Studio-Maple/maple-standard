/**
 * phases.mjs - the gate's two scan phases: BLOCKERS first, then everything else (#T32).
 *
 * Why: a gate run takes tens of minutes, and a finding that a cheap scan produces in seconds used to fail the run only at
 * its very end (the secret scan over the whole git history, for one). The cheap blocking scanners therefore run FIRST, as
 * their own phase, and a blocking finding there stops the run before any long scanner starts.
 *
 *   blockers  static / history scans that read tracked files or git objects and start no build, image, network scan
 *             or dependency-database lookup: gitleaks (tree + all refs), suppression-audit, actionlint, shellcheck, hadolint.
 *   main      every other check, as before (`predeploy.concurrency` at a time).
 *
 * A check can be moved explicitly with `phase: "blockers" | "main"` (config.mjs); without it the preset decides. Plain
 * `command` and `github` checks stay in `main` unless a project says otherwise: their cost is unknown to the gate.
 *
 * Nothing here weakens a check: every check still runs on a clean run, with the same options, and the final verdict is
 * computed ONCE over the merged results (run.mjs). The only new thing is the early stop, and it judges the phase-1
 * findings through the gate's own filters (severity floor, decision-backed exceptions, allowlist), so an excepted finding
 * never stops a run that would stamp today.
 */
import { applyAllowlist } from "./allowlist.mjs";
import { applyDecisions } from "./decisions.mjs";
import { sevRank } from "./lib.mjs";
import { runChecks } from "./check-runner.mjs";

export const PHASES = ["blockers", "main"];
/** Presets that are static scans of tracked files / git history: seconds to a couple of minutes, and they block. */
export const BLOCKER_PRESETS = new Set(["gitleaks", "suppression-audit", "actionlint", "shellcheck", "hadolint"]);

/** "blockers" or "main" for one configured check. */
export function phaseOf(check) {
  if (check.phase === "blockers" || check.phase === "main") return check.phase;
  return check.preset && BLOCKER_PRESETS.has(check.preset) ? "blockers" : "main";
}

/** Split the selected checks into the two phases, keeping config order inside each. */
export function splitPhases(selected) {
  return { blockers: selected.filter((c) => phaseOf(c) === "blockers"), main: selected.filter((c) => phaseOf(c) === "main") };
}

/**
 * The blocking findings of a PARTIAL result set, through the gate's own filters: severity floor, then decision-backed
 * entries, then the allowlist. ranChecks is empty on purpose: a stale or unused exception is only knowable once every
 * check has run, so the early stop never judges them (the final verdict still does).
 */
export function blockingOf(results, pd, { al, dl, today = new Date() }) {
  const floorBy = new Map(pd.checks.map((c) => [c.id, sevRank(c.minSeverity || pd.minSeverity)]));
  const kept = results.flatMap((r) => r.findings.filter((f) => sevRank(f.severity) >= (floorBy.get(r.id) ?? 0)));
  const decided = applyDecisions(kept, dl, { ranChecks: [], today });
  return applyAllowlist(decided.blocking, al, { ranChecks: [] }).blocking;
}

/**
 * Run the blockers phase, then (unless `stopOnBlock` and it blocked) the main phase.
 * @param {object[]} selected checks in config order
 * @param {object} [o] { log(result), say(line), stopOnBlock, only: "blockers" | undefined, judge(results) -> blocking findings }
 * @returns {Promise<{results:object[], timing:object, phases:object[], stoppedAt:string|null, blockerFindings:object[], notRun:string[]}>}
 *   results are back in config order; timing is the merged runChecks timing plus `phases`.
 */
export async function runPhases(selected, pd, ctx, { log = () => {}, say = () => {}, stopOnBlock = false, only = null, judge = () => [] } = {}) {
  const { blockers, main } = splitPhases(selected);
  const t0 = Date.now();
  const phases = [];
  const results = [];
  let checkMsSum = 0;
  let stoppedAt = null;
  let blockerFindings = [];
  const note = (name, list, r, extra = {}) => {
    phases.push({ name, checks: list.map((c) => c.id), wallMs: r.timing.wallMs, checkMsSum: r.timing.checkMsSum, ...extra });
    results.push(...r.results);
    checkMsSum += r.timing.checkMsSum;
  };
  const order = main.length || only ? `${blockers.length} blocker check(s), then ${main.length} main check(s)` : `${blockers.length} blocker check(s)`;
  say(`  phases: blockers first (${order})`);
  if (blockers.length) {
    say(`  phase 1/2 blockers: ${blockers.map((c) => c.id).join(", ")} - a blocking finding here stops the run${stopOnBlock ? "" : " (not on this run: it cannot stamp)"}`);
    const r = await runChecks(blockers, pd, ctx, { log });
    note("blockers", blockers, r);
    blockerFindings = judge(r.results);
    if (blockerFindings.length && stopOnBlock) stoppedAt = "blockers";
  } else say("  phase 1/2 blockers: none configured among the selected checks");
  const notRun = [];
  if (only === "blockers") notRun.push(...main.map((c) => c.id));
  else if (stoppedAt) {
    notRun.push(...main.map((c) => c.id));
    phases.push({ name: "main", checks: main.map((c) => c.id), skipped: true, wallMs: 0, checkMsSum: 0 });
    say(`  STOPPED after the blockers phase: ${blockerFindings.length} blocking finding(s); ${main.length} long check(s) not started`);
  } else if (main.length) {
    say(`  phase 2/2 main: ${main.map((c) => c.id).join(", ")}`);
    const r = await runChecks(main, pd, ctx, { log });
    note("main", main, r);
  }
  const order2 = new Map(selected.map((c, i) => [c.id, i]));
  results.sort((a, b) => order2.get(a.id) - order2.get(b.id));
  const wallMs = Date.now() - t0;
  const timing = { startedAt: new Date(t0).toISOString(), endedAt: new Date(t0 + wallMs).toISOString(), wallMs, concurrency: pd.concurrency, checkMsSum, phases };
  return { results, timing, phases, stoppedAt, blockerFindings, notRun };
}
