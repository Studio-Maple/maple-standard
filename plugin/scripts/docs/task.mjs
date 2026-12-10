#!/usr/bin/env node
/** Task-ledger CLI. The MapleLens desk, not this CLI, commits ledger edits. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDocsConfig } from "./lib/config.mjs";
import { allocateAndInsert } from "./next-task-id.mjs";
import { setTaskFields } from "../agent-wt/task-fields.mjs";
import { intentLedgerPath, resolvePmSession } from "./lib/intent.mjs";
import { askLines, setTaskBlock } from "./lib/task-blocks.mjs";
import { EXAMPLE, bulkLoss, isClosed, problemsOf, tasksIn } from "./check-ledger.mjs";
import { SHA_RE, ancestorOfTarget, closeRefusal, codeRepoOf, evidenceNone, evidenceProblem, isDone, landedSha } from "./lib/close-evidence.mjs";

const STATUSES = new Set(["open", "in progress", "blocked", "review", "done", "failed", "cancelled"]);
const KEYS = new Set(["status", "priority", "area", "plain", "goal", "size", "worktree", "landed", "blocks", "by", "planned", "due", "depends", "parent", "phases", "phase", "waits", "why", "evidence"]);
const DATE_KEYS = new Set(["planned", "due"]);
const taskLine = /^- \[([ x])\] \*\*#T(\d+) — (.*?)\.\*\*(.*)$/;

const USAGE = `usage: task.mjs [--root <repo> | --app <tenant>] <command> [args]
  list [--status <status>]
  add <title> --planned YYYY-MM-DD [--by "<session>"] [--body <text>] [--section <name>] [--set key=value ...]
  set <ID> key=value [key=value ...]
  set <ID> --ask "<question>" --option "<label> — <detail>" --option "<label> — <detail>" [--option ...]
        owner question: sets \`waits: owner — <question>\` and the \`ask:\` block; the FIRST --option is the recommended one (2-4 options)
  set <ID> --step "<what the owner must do>" [--step ...]   action steps (\`steps:\` block); combine with why=... and waits="owner — ..."
  done <ID>      closes the task; needs evidence (the close rule): \`landed: <sha>\` on the task, with that sha an ancestor of the target branch
                 (repo.devBranch, else the remote default; checked in the CODE repo), OR \`evidence: none\` with a \`why:\` line
  done <ID> --landed <sha>                       sets \`landed: <sha>\`, checks it, and closes in one command
  done <ID> --no-evidence --why "<reason>"       work with no code change (decision, research, owner action): sets \`evidence: none\` + \`why:\` and closes
                 \`set <ID> status=done\` follows the same rule. Tasks already closed are never re-checked.
  title <ID> "<new title>"
  --help, -h: this text`;
class UsageError extends Error { exitCode = 2; }
function fail(message) { throw new Error(message); }
function usageFail(message) { throw new UsageError(`${message}
${USAGE}`); }
function taskRef(value) {
  const m = /^(?:#T)?(\d+)$/.exec(String(value));
  if (!m) fail(`invalid task ID: ${value}`);
  return `#T${Number(m[1])}`;
}
function rootFromGit() {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status !== 0) fail("could not determine repository root; pass --root <repo>");
  return resolve(r.stdout.trim());
}
function localDesks(env) {
  const file = env.MAPLE_DESKS_JSON || resolve(env.LOCALAPPDATA || "", "MapleLens", "desks.json");
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const entries = Array.isArray(data) ? data : data.desks ?? data.entries ?? [];
    return Array.isArray(entries) ? entries : Object.values(entries);
  } catch {
    fail(`could not read MapleLens desks file: ${file}`);
  }
}
function rootFromApp(slug, env) {
  const local = localDesks(env).filter((desk) => desk?.kind === "local");
  const want = String(slug).toLowerCase();
  const desk = local.find((item) => String(item.tenant).toLowerCase() === want || String(item.app ?? "").toLowerCase() === want);
  if (!desk) fail(`unknown app "${slug}". Known local tenants: ${local.map((item) => item.tenant).filter(Boolean).join(", ") || "(none)"}`);
  if (!desk.stateDir) fail(`local app "${slug}" has no stateDir`);
  return dirname(dirname(resolve(desk.stateDir)));
}
function parseField(value) {
  const i = value.indexOf("=");
  if (i <= 0) fail(`invalid field: ${value}`);
  const key = value.slice(0, i);
  const fieldValue = value.slice(i + 1);
  if (!KEYS.has(key)) fail(`invalid task field: ${key}`);
  if (key === "status" && !STATUSES.has(fieldValue)) fail(`invalid status: ${fieldValue}`);
  if (DATE_KEYS.has(key) && fieldValue && !/^\d{4}-\d{2}-\d{2}$/.test(fieldValue)) fail(`invalid ${key}: ${fieldValue} (use YYYY-MM-DD, e.g. ${key}=2026-12-10)`);
  return [key, fieldValue];
}
function parse(argv) {
  let root = null, app = null;
  const args = [];
  // Strict flags over the WHOLE argv: help anywhere prints usage; any flag outside the known set is a usage error (exit 2).
  // Task IDs and key=value pairs never start with "-", so this cannot swallow a legitimate argument.
  const VALUE_FLAGS = new Set(["--root", "--app", "--status", "--body", "--section", "--planned", "--by", "--set", "--ask", "--option", "--step", "--landed", "--why"]);
  const BOOL_FLAGS = new Set(["--no-evidence"]);
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  for (let i = 0; i < argv.length; i++) {
    if (VALUE_FLAGS.has(argv[i])) i++;
    else if (BOOL_FLAGS.has(argv[i])) continue;
    else if (argv[i].startsWith("-")) usageFail(`unknown flag: ${argv[i]}`);
  }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") root = argv[++i] || fail("--root requires a value");
    else if (argv[i] === "--app") app = argv[++i] || fail("--app requires a value");
    else args.push(argv[i]);
  }
  if (root && app) fail("use either --root or --app, not both");
  return { root, app, args };
}
/** `set` arguments: key=value pairs plus the block flags --ask <question>, --option <text> (repeatable), --step <text> (repeatable). */
function splitBlockFlags(rest) {
  const out = { ask: undefined, options: [], steps: [], plain: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--ask") out.ask = rest[++i] ?? fail("--ask requires the question");
    else if (rest[i] === "--option") out.options.push(rest[++i] ?? fail("--option requires \"<label> — <detail>\""));
    else if (rest[i] === "--step") out.steps.push(rest[++i] ?? fail("--step requires the action text"));
    else out.plain.push(rest[i]);
  }
  return out;
}
function requireTask(text, ref) {
  const task = tasksIn(text).find((item) => item.id === ref);
  if (!task) fail(`task ${ref} not found`);
  return task;
}
/** Ledger flow rule (D096): refuse a change that leaves the task with a problem it did not have before. */
function enforceFlow(beforeText, afterText, ref, today) {
  const find = (text) => tasksIn(text).find((t) => t.id === ref);
  const before = find(beforeText), after = find(afterText);
  if (!after) return;
  const had = new Set(before ? problemsOf(before, today).errors : []);
  const added = problemsOf(after, today).errors.filter((e) => !had.has(e));
  if (added.length) fail(`refused (ledger flow rule D096, owner-session rule D098) for ${ref}:\n  - ${added.join("\n  - ")}\n  ${EXAMPLE}`);
}
/**
 * Close rule: a task newly closed as done needs `landed: <sha>` (an ancestor of the target branch, checked in the CODE repo
 * `root`) or `evidence: none` + `why:`. `fields` are the task's fields as they will be after the write.
 * `unchecked` (only for `--app` with `--landed`): no code repo resolvable, so accept the sha as given and say so.
 * @returns {string} an extra note for the output ("" when nothing to add); throws when the close is refused.
 */
function enforceClose(root, ref, fields, { unchecked = false } = {}) {
  const problem = evidenceProblem(fields);
  if (problem) fail(closeRefusal(ref, problem));
  if (evidenceNone(fields)) return "";
  const sha = landedSha(fields.landed);
  const repo = codeRepoOf(root);
  if (!repo) {
    if (unchecked) return `note: ancestry of ${sha} was not checked (no code repo resolvable from this app; the sha is recorded as given)`;
    fail(closeRefusal(ref, `git cannot answer: ${root} is not inside a git repository, so landing of ${sha} could not be checked (run from the code repo, or pass --root <code repo>)`));
  }
  const res = ancestorOfTarget(repo, sha);
  if (!res.ok) fail(closeRefusal(ref, res.why));
  return "";
}
/**
 * Every ledger write of this CLI passes the bulk-loss rule (check-ledger.mjs): the new text may not make more than 3 open tasks
 * vanish from the file on disk. done / cancel / set / title never remove an entry, so this only fires on a bug or a bad caller.
 */
export function writeLedger(file, text) {
  const loss = bulkLoss(existsSync(file) ? readFileSync(file, "utf8") : null, text, file);
  if (loss.error) fail(`refused (ledger bulk-loss rule), nothing written: ${loss.error}`);
  if (loss.warning) process.stderr.write(`ledger bulk-loss rule: ${loss.warning}\n`);
  writeFileSync(file, text, "utf8");
}
const write = writeLedger;
/**
 * Make sure the `## Inbox` heading exists. A ledger without one gets it right before the first `##` section (so after the
 * `# Title` and any intro text); with no `##` at all, right after the title; with no title, at the very top. Front matter
 * stays first. Returns the text unchanged when the heading exists.
 */
export function ensureInbox(text) {
  if (/^## Inbox\s*$/m.test(text)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const front = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text)?.[0] ?? "";
  const rest = text.slice(front.length);
  const heading = `## Inbox${eol}${eol}`;
  const first = /^## /m.exec(rest);
  if (first) return front + rest.slice(0, first.index) + heading + rest.slice(first.index);
  const title = /^# .*(?:\r?\n|$)/m.exec(rest);
  if (title) {
    const end = title.index + title[0].length;
    const head = rest.slice(0, end).replace(/(\r?\n)?$/, eol);
    return front + head + eol + heading + rest.slice(end).replace(/^(\r?\n)+/, "");
  }
  return front + heading + rest;
}

export async function run(argv, env = process.env) {
  const parsed = parse(argv);
  if (parsed.help) return USAGE;
  const root = parsed.app ? rootFromApp(parsed.app, env) : parsed.root ? resolve(parsed.root) : rootFromGit();
  // resolveDocsConfig prefers the intent ledger (desk.json, then docs.intentRepo) over the in-repo docs.tasks path,
  // so a stale checkout of the app cannot point at an old in-repo ledger. --app resolves its root the same way.
  const file = resolveDocsConfig(root, env).tasks;
  const [verb = "list", ...rest] = parsed.args;
  if (verb === "list") {
    if (rest.length && (rest.length !== 2 || rest[0] !== "--status")) fail("usage: list [--status <status>]");
    const status = rest[1];
    if (status && !STATUSES.has(status)) fail(`invalid status: ${status}`);
    const out = tasksIn(readFileSync(file, "utf8"))
      .filter((task) => !task.checked && (!status || (task.fields.status || "open") === status))
      .map((task) => `${task.id} [${task.fields.status || "open"}] ${task.title}`);
    return out.join("\n");
  }
  if (verb === "add") {
    const title = rest.shift();
    if (!title) fail("usage: add <title> --planned YYYY-MM-DD [--body ...] [--section ...] [--set key=value]");
    let body = "No details.", section = "Inbox";
    const fields = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--body") body = rest[++i] ?? fail("--body requires a value");
      else if (rest[i] === "--section") section = rest[++i] ?? fail("--section requires a value");
      else if (rest[i] === "--planned") fields.push(parseField(`planned=${rest[++i] ?? fail("--planned requires YYYY-MM-DD")}`));
      else if (rest[i] === "--by") fields.push(parseField(`by=${rest[++i] ?? fail("--by requires a session name")}`));
      else if (rest[i] === "--set") fields.push(parseField(rest[++i] ?? fail("--set requires key=value")));
      // Accept `--set a=b c=d` as well as repeated --set flags.
      else if (rest[i].includes("=")) fields.push(parseField(rest[i]));
      else if (rest[i].startsWith("-")) usageFail(`unknown flag: ${rest[i]}`);
      else fail(`unknown argument: ${rest[i]}`);
    }
    // Owner-session rule (D098): `by:` comes from --by / by=, else the app's PM session (desk.json, then maple.config.json).
    if (!fields.some(([k]) => k === "by")) {
      const pm = resolvePmSession(root, undefined, { app: parsed.app, env });
      if (!pm) fail(`refused (owner-session rule D098): a new task needs \`by: <session name>\` and this app has no default PM session.
  Pass --by "<session>" (e.g. add "Title" --planned 2026-12-10 --by "pm-myapp"), or set pmSession in .maplelens/desk.json or maple.config.json maplework.pmSession.`);
      fields.push(["by", pm]);
    }
    // Refuse BEFORE allocating, so a refused add does not burn an ID.
    const bad = problemsOf({ checked: false, fields: Object.fromEntries(fields) }, env.MAPLE_TODAY || undefined).errors;
    if (bad.length) fail(`refused (ledger flow rule D096, owner-session rule D098): a new task needs a planned date and an owner session (and a trigger if it waits).\n  - ${bad.join("\n  - ")}\n  e.g. add "Title" --planned 2026-12-10 --by "pm-myapp"   (or planned=2026-12-10 by=pm-myapp)`);
    const id = await allocateAndInsert({ kind: "task", section, title, body, paths: { tasks: file }, env, root, prepareTasks: section === "Inbox" ? ensureInbox : undefined });
    if (fields.length) write(file, setTaskFields(readFileSync(file, "utf8"), id, fields));
    return `Added ${id}: ${title}`;
  }
  if (verb === "set") {
    const ref = taskRef(rest.shift());
    const { ask, options, steps, plain } = splitBlockFlags(rest);
    if (ask === undefined && options.length) fail("--option needs --ask \"<question>\"");
    if (!plain.length && ask === undefined && !steps.length) fail("usage: set <ID> key=value [key=value ...]  |  set <ID> --ask \"<question>\" --option \"<label> — <detail>\" --option \"...\"  |  set <ID> --step \"<action>\"");
    if (ask !== undefined && (!ask.trim() || options.length < 2 || options.length > 4)) fail(`--ask needs a question and 2-4 --option values (got ${options.length}); the first option is the recommended answer`);
    const fields = plain.map(parseField);
    if (ask !== undefined) fields.push(["waits", `owner — ${ask.trim()}`]);
    const text = readFileSync(file, "utf8");
    requireTask(text, ref);
    let next = setTaskFields(text, ref, fields);
    if (ask !== undefined) next = setTaskBlock(next, ref, "ask", askLines(options));
    if (steps.length) next = setTaskBlock(next, ref, "steps", steps.map((s) => `    - ${s.trim()}`));
    const clearsBy = fields.some(([k, v]) => k === "by" && !v.trim());
    if (clearsBy && !isClosed(tasksIn(next).find((t) => t.id === ref))) fail(`refused (owner-session rule D098) for ${ref}: \`by:\` cannot be cleared on an open task; name the owner session instead (set ${ref} by="pm-myapp").`);
    enforceFlow(text, next, ref, env.MAPLE_TODAY || undefined);
    const before = tasksIn(text).find((t) => t.id === ref), after = tasksIn(next).find((t) => t.id === ref);
    if (after && isDone(after) && !(before && isDone(before))) enforceClose(root, ref, after.fields);
    // The checkbox follows the status: readers (the desk, check-ledger) take `- [x]` as closed, so a reopen must uncheck it and a close by `set` must check it.
    const st = fields.find(([k]) => k === "status")?.[1]?.trim().toLowerCase();
    if (after && st) {
      const eol = next.includes("\r\n") ? "\r\n" : "\n";
      const ls = next.split(/\r?\n/);
      if (st === "done") ls[after.line] = ls[after.line].replace("- [ ]", "- [x]");
      else if (st !== "cancelled") ls[after.line] = ls[after.line].replace(/- \[[xX]\]/, "- [ ]");
      next = ls.join(eol);
    }
    write(file, next);
    return `Updated ${ref}: ${[...fields.map(([k, v]) => `${k}=${v}`), ...(ask !== undefined ? [`ask=${options.length} options`] : []), ...(steps.length ? [`steps=${steps.length}`] : [])].join(", ")}`;
  }
  if (verb === "done") {
    const ref = taskRef(rest.shift());
    let landed, why, noEvidence = false;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--landed") landed = rest[++i] ?? fail("--landed requires a commit sha");
      else if (rest[i] === "--why") why = rest[++i] ?? fail("--why requires the reason");
      else if (rest[i] === "--no-evidence") noEvidence = true;
      else fail("usage: done <ID> [--landed <sha> | --no-evidence --why \"<reason>\"]");
    }
    if (landed !== undefined && noEvidence) fail("use either --landed <sha> or --no-evidence, not both");
    if (landed !== undefined && !SHA_RE.test(landed.trim())) fail(`invalid --landed ${landed} (a commit sha of 7-40 hex characters)`);
    if (why !== undefined && !noEvidence) fail("--why goes with --no-evidence");
    if (noEvidence && !String(why ?? "").trim()) fail("--no-evidence needs --why \"<what was done instead of a code change>\"");
    if (noEvidence && why.length > 600) fail(`--why is ${why.length} chars (cap 600); keep it to one short line`);
    let text = readFileSync(file, "utf8");
    const task = requireTask(text, ref);
    const extra = [];
    let note = "";
    if (!isDone(task)) {
      if (landed !== undefined) extra.push(["landed", landed.trim()]);
      if (noEvidence) extra.push(["evidence", "none"], ["why", why.trim().replace(/\s+/g, " ")]);
      note = enforceClose(root, ref, { ...task.fields, ...Object.fromEntries(extra) }, { unchecked: Boolean(parsed.app) && landed !== undefined });
    }
    const lines = text.split(/\r?\n/);
    lines[task.line] = lines[task.line].replace("- [ ]", "- [x]");
    text = lines.join(text.includes("\r\n") ? "\r\n" : "\n");
    write(file, setTaskFields(text, ref, [...extra, ["status", "done"]]));
    return `Done: ${ref}${note ? `
${note}` : ""}`;
  }
  if (verb === "title") {
    const ref = taskRef(rest.shift());
    const title = rest.shift();
    if (!title || !title.trim() || rest.length) fail('usage: title <ID> "<new title>"');
    const text = readFileSync(file, "utf8");
    const task = requireTask(text, ref);
    const lines = text.split(/\r?\n/);
    lines[task.line] = lines[task.line].replace(taskLine, (_all, box, num, _old, suffix) => `- [${box}] **#T${num} — ${title.replace(/\.$/, "")}.**${suffix}`);
    write(file, lines.join(text.includes("\r\n") ? "\r\n" : "\n"));
    return `Updated title: ${ref}`;
  }
  fail(`unknown command: ${verb}`);
}

function isMain() { return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
if (isMain()) run(process.argv.slice(2)).then((out) => { if (out) process.stdout.write(out + "\n"); }).catch((err) => { process.stderr.write(`${err.message || String(err)}\n`); process.exit(err.exitCode ?? 1); });
