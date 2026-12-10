/**
 * close-evidence.mjs - a task closes as `done` only with evidence (landed-SHA close rule).
 * Evidence is `landed: <sha>` where the sha is an ancestor of the project's target branch, OR `evidence: none` together
 * with a `why:` line (work with no code change: a decision, research, an owner action). Used by task.mjs (`done`,
 * `set status=done`: full check incl. git ancestry) and by ledger-guard (text-level only: the fields must be there).
 * Only NEW closes are checked; tasks already closed are never re-validated.
 */
import { spawnSync } from "node:child_process";
import { isClosed, tasksIn } from "../check-ledger.mjs";
import { loadMapleConfig } from "./config.mjs";

export const SHA_RE = /^[0-9a-f]{7,40}$/i;
const CMD = "node plugin/scripts/docs/task.mjs";

/** The sha in a `landed:` value: the last hex token of 7-40 chars (`<sha>` or `<date> <short-sha>`), else null. */
export function landedSha(value) {
  const tokens = String(value ?? "").trim().split(/\s+/).filter((t) => SHA_RE.test(t));
  return tokens.length ? tokens[tokens.length - 1] : null;
}
/** `evidence: none` (any case). */
export const evidenceNone = (fields) => String(fields.evidence ?? "").trim().toLowerCase() === "none";
/** Closed as done (box checked or `status: done`), as opposed to cancelled: only `done` needs evidence. */
export const isDone = (t) => t.fields.status === "done" || (t.checked && t.fields.status !== "cancelled");

/** Text-level evidence problem of a task's fields: null when fine, else the missing-field line. */
export function evidenceProblem(fields) {
  if (evidenceNone(fields)) return String(fields.why ?? "").trim() ? null : "`evidence: none` needs a `why:` line saying what was done instead of a code change";
  if (String(fields.evidence ?? "").trim()) return `\`evidence: ${fields.evidence}\` is not valid (the only value is \`none\`, with a \`why:\` line)`;
  return landedSha(fields.landed) ? null : "missing `landed: <sha>` (the commit that landed the work on the target branch)";
}
const fix = (ref) => `  work that landed:        ${CMD} done ${ref.replace(/^#T/, "T")} --landed <sha>\n  no code change (decision, research, owner action):  ${CMD} done ${ref.replace(/^#T/, "T")} --no-evidence --why "<what was done instead>"`;
/** The refusal text: names the problem and prints the exact commands that fix it. */
export function closeRefusal(ref, problem) {
  return `refused (a task closes with evidence) for ${ref}: ${problem}.\n${fix(ref)}`;
}

/** Tasks that this edit newly flips to done (they existed open in `before`), as { id, fields } with their text-level problem. */
export function newCloseProblems(beforeText, afterText) {
  const before = new Map(tasksIn(beforeText ?? "").map((t) => [t.id, t]));
  const out = [];
  for (const t of tasksIn(afterText)) {
    const b = before.get(t.id);
    if (!b || isClosed(b) || !isDone(t)) continue;
    const problem = evidenceProblem(t.fields);
    if (problem) out.push({ id: t.id, problem });
  }
  return out;
}

const git = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/** The git toplevel of `dir`, or null when it is not inside a git work tree. */
export function codeRepoOf(dir) {
  const r = git(dir, ["rev-parse", "--show-toplevel"]);
  return r.error || r.status !== 0 ? null : r.stdout.trim() || null;
}
/** Target branch the way the land scripts resolve it: repo.devBranch, repo.prodBranch, the remote's default branch, else main. */
export function targetBranch(codeRoot) {
  const repo = loadMapleConfig(codeRoot)?.repo ?? {};
  const remote = repo.remote || "origin";
  let branch = repo.devBranch || repo.prodBranch || "";
  if (!branch) {
    const head = git(codeRoot, ["symbolic-ref", `refs/remotes/${remote}/HEAD`]);
    if (head.status === 0) branch = head.stdout.trim().replace(`refs/remotes/${remote}/`, "");
  }
  return { remote, branch: branch || "main" };
}
/**
 * Is `sha` an ancestor of the target branch? Checks origin/<branch> as it is (no fetch), then the local branch.
 * @returns {{ ok: boolean, why?: string }} `why` explains a refusal; git failing to answer is a refusal, never a guess.
 */
export function ancestorOfTarget(codeRoot, sha) {
  const { remote, branch } = targetBranch(codeRoot);
  const commit = git(codeRoot, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
  if (commit.status !== 0) return { ok: false, why: `git cannot find commit ${sha} in ${codeRoot} (wrong repo, mistyped sha, or not fetched yet), so landing on ${branch} could not be checked` };
  const full = commit.stdout.trim();
  const refs = [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`].filter((ref) => git(codeRoot, ["rev-parse", "--verify", "--quiet", ref]).status === 0);
  if (!refs.length) return { ok: false, why: `git has neither ${remote}/${branch} nor ${branch} in ${codeRoot}, so landing on the target branch could not be checked` };
  let answered = false;
  for (const ref of refs) {
    const r = git(codeRoot, ["merge-base", "--is-ancestor", full, ref]);
    if (r.status === 0) return { ok: true };
    if (r.status === 1) answered = true;
  }
  return answered
    ? { ok: false, why: `commit ${sha} is not an ancestor of ${refs.map((r) => r.replace(/^refs\/(?:remotes|heads)\//, "")).join(" or ")}: it has not landed there yet (land it first, or fix the sha)` }
    : { ok: false, why: `git could not tell whether ${sha} is an ancestor of ${branch}` };
}
