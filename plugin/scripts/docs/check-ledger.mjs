#!/usr/bin/env node
/**
 * check-ledger.mjs - the ledger flow rule (D096, #T944): every open task carries `planned: YYYY-MM-DD`, and a task
 * that waits (status blocked) names a machine-readable trigger: `depends: #T###` or `waits: <owner|session X|event Y> — <what>`.
 * `blocks:` stays the human description and never satisfies the rule. An `open` task with a past `planned` date
 * and no depends/waits is OVERDUE: a warning, never a refusal.
 * The owner-session rule (D098) lives here too: every open task carries `by: <session name>`, the name of its responsible
 * owner session. Never a person or a placeholder (`by: owner`, `by: me`).
 *
 * The bulk-loss rule lives here too: one change may not make more than 3 OPEN tasks vanish from a tasks.md (present neither
 * open, closed nor cancelled afterwards), nor drop more than half of its entries (20 or more) with an open one among them.
 * Closed and cancelled entries may leave freely (the sweep). No override: a bulk cleanup closes or cancels the tasks first.
 *
 * Self-contained on purpose (node builtins only): the pre-commit hook installer copies this one file into the repo's
 * maple-hooks dir, and task.mjs / the PreToolUse guard import the same functions, so there is one definition of the rule.
 *
 *   node check-ledger.mjs <tasks.md> [more tasks.md ...]   exit 1 listing `#T### — what is missing`
 *     --warn      print only, exit 0 (backfill period)
 *     --json      machine-readable result
 *     --today D   override today's date (tests)
 *   node check-ledger.mjs --staged [--repo <dir>]          pre-commit: every staged tasks.md vs its HEAD version; fails only on NEW violations,
 *                                                          and on a bulk loss of open tasks (which --warn does not relax). A deleted
 *                                                          tasks.md counts as emptied; a renamed one is compared with its old path.
 *   --help, -h   print usage, exit 0. An unknown flag: usage, exit 2. Never read as a file path; nothing is read or written.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const taskLine = /^- \[([ x])\] \*\*#T(\d+) — (.*?)\.\*\*(.*)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEPENDS = /^#T\d+(?:\s*[, ]\s*#T\d+)*$/;
const WAITS = /^(?:owner|session\s+(?:"[^"\n]+"|(?!")\S+)|event\s+\S.*?)\s+[—–-]\s+\S/;
const WHY_MAX = 600, OPTION_LABEL_MAX = 60, OPTION_DETAIL_MAX = 300;
const CLOSED = new Set(["done", "cancelled"]);

export const EXAMPLE = "e.g. `planned: 2026-12-10`, `by: pm-myapp` (the owner SESSION, never a person), and for a waiting task `depends: #T921` or `waits: owner — approve the cost`";

/** Values that name a person or a placeholder, not a session (D098). Compared case-insensitively. */
export const NOT_A_SESSION = new Set(["owner", "me", "myself", "i", "user", "human", "nobody", "none", "n/a", "tbd", "unassigned", "?"]);

export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

const RECOMMENDED = /\s*\(recommended\)\s*$/i;
/** One `ask:` option line (without its `- `): { label, detail, recommended }. Split at the first " — "; a trailing "(recommended)" is stripped and flagged. */
export function parseOption(raw) {
  let text = raw.trim();
  const recommended = RECOMMENDED.test(text);
  if (recommended) text = text.replace(RECOMMENDED, "").trim();
  const m = /^(.*?)(?:\s+|^)[—–]\s+(.*)$/.exec(text);
  let label = (m ? m[1] : text).trim(), rec = recommended;
  if (RECOMMENDED.test(label)) { label = label.replace(RECOMMENDED, "").trim(); rec = true; } // `Keep the hold (recommended) — ...` (marker after the label) counts too
  return { label, detail: (m ? m[2] : "").trim(), recommended: rec };
}

/** Parse the ledger into tasks: { line, checked, id, title, fields }. */
export function tasksIn(text) {
  const lines = text.split(/\r?\n/), tasks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = taskLine.exec(lines[i]);
    if (!m) continue;
    const fields = {};
    let askIndent = -1, block = "ask"; // inside an `ask:` (or `steps:`) block: deeper `- ...` lines are items, never fields
    for (let j = i + 1; j < lines.length && !/^- \[[^\]]+\] /.test(lines[j]); j++) {
      const indent = /^[ \t]*/.exec(lines[j])[0].length;
      if (askIndent >= 0 && indent >= askIndent) { // options sit at the same depth as `ask:` or deeper
        const o = /^[ \t]+- (.*)$/.exec(lines[j]);
        if (o) { fields[block].push(block === "ask" ? parseOption(o[1]) : o[1].trim()); continue; }
        if (indent > askIndent) continue;
      }
      askIndent = -1;
      const f = /^(?: {2,}|\t+)([^:\s][^:]*):\s?(.*)$/.exec(lines[j]);
      if (!f) continue;
      if ((f[1] === "ask" || f[1] === "steps") && !f[2].trim()) { block = f[1]; fields[block] = []; askIndent = indent; } else fields[f[1]] = f[2].trim();
    }
    tasks.push({ line: i, checked: m[1] === "x", id: `#T${m[2]}`, title: m[3], fields });
  }
  return tasks;
}

export const isClosed = (t) => t.checked || CLOSED.has(t.fields.status || "open");

const OWNER_WAIT = /^owner\s+[—–-]\s+\S/;
/** Owner-wait quality (#T22), warnings only: an owner wait is one question with context and answers, and ends when the task does. */
export function ownerWaitWarnings(task) {
  const f = task.fields, w = [];
  if (!OWNER_WAIT.test(f.waits ?? "")) return w;
  const status = f.status || "open";
  if (task.checked || status === "done" || status === "cancelled" || status === "archived") return [`this task is ${task.checked ? "done" : status} but still has \`waits: owner\`: remove the \`waits:\` line so it leaves the owner queue`];
  const options = Array.isArray(f.ask) ? f.ask : [];
  const steps = Array.isArray(f.steps) ? f.steps.length : (f.steps ?? "") ? 1 : 0;
  const n = task.id.slice(2);
  if (!f.why) w.push(`waits on the owner without a \`why:\` (one line of context). Fix: task.mjs set ${n} why="<one line of context>"`);
  if (options.length < 2 && !steps) w.push(`waits on the owner without an \`ask:\` (one question, 2-4 \`- <label> — <detail>\` options, recommended answer first) or \`steps:\` (what the owner must do). Fix: task.mjs set ${n} --ask "<question>" --option "<recommended label> — <detail>" --option "<other label> — <detail>"   (or --step "<what you must do>")`);
  else if (options.length >= 2 && (!options[0].recommended || options.some((o, i) => i > 0 && o.recommended))) w.push(`\`ask:\` should list the recommended option first and end it with \`(recommended)\`. Fix: task.mjs set ${n} --ask "<question>" --option "<recommended> — <detail>" --option "<other> — <detail>" (the first --option is marked recommended)`);
  return w;
}

/** Problems of one task: { errors: string[], warnings: string[] }. */
export function problemsOf(task, today = todayLocal()) {
  const errors = [], warnings = ownerWaitWarnings(task);
  if (isClosed(task)) return { errors, warnings };
  const f = task.fields, status = f.status || "open";
  const planned = f.planned ?? "";
  if (!planned) errors.push("missing `planned: YYYY-MM-DD` (every open task is scheduled; an estimate is fine)");
  else if (!DATE.test(planned)) errors.push(`\`planned: ${planned}\` is not a date (use YYYY-MM-DD)`);
  const by = (f.by ?? "").trim();
  if (!by) errors.push("missing `by: <session name>` (every open task names its owner session, e.g. `by: pm-myapp`; a session, not a person)");
  else if (NOT_A_SESSION.has(by.toLowerCase())) errors.push(`\`by: ${by}\` is not a session name (name the responsible owner SESSION, e.g. \`by: pm-myapp\`; not \`owner\` or \`me\`)`);
  if (f.depends !== undefined && f.depends !== "" && !DEPENDS.test(f.depends)) errors.push(`\`depends: ${f.depends}\` is malformed (use \`depends: #T921\` or \`depends: #T921, #T922\`)`);
  if (f.waits !== undefined && f.waits !== "" && !WAITS.test(f.waits)) errors.push(`\`waits: ${f.waits}\` is malformed (use \`waits: owner — <what>\`, \`waits: session <name> — <what>\` or \`waits: event <date or description> — <what>\`)`);
  // Owner-wait detail (`why:` one line, `ask:` 2-4 options): the desk mirror reads these, so the limits are hard.
  if (typeof f.why === "string" && f.why.length > WHY_MAX) errors.push(`\`why:\` is ${f.why.length} chars (cap ${WHY_MAX}); keep it to one short line`);
  if (Array.isArray(f.ask)) {
    if (f.ask.length === 0) errors.push("`ask:` has no options; list 2–4 `- <label> — <detail>` lines under it");
    else if (f.ask.length < 2 || f.ask.length > 4) errors.push(`\`ask:\` has ${f.ask.length} option(s) (need 2-4, one \`- <label> — <detail>\` line each)`);
    const seen = new Set();
    for (const o of f.ask) {
      if (!o.label || o.label.length > OPTION_LABEL_MAX) errors.push(`\`ask:\` option label "${o.label.slice(0, 30)}" must be 1-${OPTION_LABEL_MAX} chars`);
      if (seen.has(o.label.toLowerCase())) errors.push(`\`ask:\` option label "${o.label}" is duplicated (labels are unique ignoring case)`);
      seen.add(o.label.toLowerCase());
      if (o.detail.length > OPTION_DETAIL_MAX) errors.push(`\`ask:\` option "${o.label.slice(0, 30)}" detail is ${o.detail.length} chars (cap ${OPTION_DETAIL_MAX})`);
    }
    if (f.ask.filter((o) => o.recommended).length > 1) errors.push("`ask:` has more than one option marked `(recommended)` (at most one)");
  }
  if ((f.why !== undefined || f.ask !== undefined) && !/^owner\s+[—–-]\s+\S/.test(f.waits ?? "")) warnings.push("`why:` / `ask:` only reach the owner queue with `waits: owner — <question>` on the task (they are ignored without it)");
  const trigger = Boolean(f.depends) || Boolean(f.waits);
  if (status === "blocked" && !trigger) errors.push("blocked but waits on nothing machine-readable: add `depends: #T###` or `waits: owner — <what>` / `waits: session <name or \"title with spaces\"> — <what>` / `waits: event <date or description> — <what>` (`blocks:` alone is only the human description)");
  if (status === "open" && !trigger && DATE.test(planned) && planned < today) warnings.push(`overdue: planned ${planned} has passed and nobody is on it (start it, replan, or add depends/waits)`);
  return { errors, warnings };
}

/** @returns {{ violations: {id:string,problem:string}[], warnings: {id:string,problem:string}[] }} */
export function checkText(text, today = todayLocal()) {
  const violations = [], warnings = [];
  for (const t of tasksIn(text)) {
    const p = problemsOf(t, today);
    for (const m of p.errors) violations.push({ id: t.id, problem: m });
    for (const m of p.warnings) warnings.push({ id: t.id, problem: m });
  }
  return { violations, warnings };
}

const sig = (v) => `${v.id}|${v.problem}`;
/** Violations in `after` that `before` did not already have (pre-existing ones never block an unrelated edit). */
export function newViolations(before, after, today = todayLocal()) {
  const had = new Set(checkText(before ?? "", today).violations.map(sig));
  return checkText(after, today).violations.filter((v) => !had.has(sig(v)));
}

export const formatViolations = (list) => list.map((v) => `${v.id} — ${v.problem}`).join("\n");

// --- Bulk-loss rule: open tasks may not vanish in bulk. One pure definition, used by --staged, the PreToolUse guard and task.mjs.
export const LOSS_MAX_OPEN = 3, LOSS_MIN_TASKS = 4, LOSS_WHOLESALE_MIN = 20, LOSS_LIST_MAX = 20;
const ENTRY = /^- \[([ xX])\] \*\*#T(\d+)(?!\d)/; // looser than taskLine on purpose: a mangled title still counts as "present"
const NOT_OPEN = new Set(["done", "cancelled", "archived"]);
export const LOSS_FIX = "Fix: restore them, or close or cancel each one with task.mjs (`task.mjs done <ID> --landed <sha>`, `task.mjs done <ID> --no-evidence --why \"<reason>\"`, `task.mjs set <ID> status=cancelled`); closed and cancelled entries may be removed in a later change. There is no override flag: a real bulk cleanup is done by closing or cancelling the tasks, which is recorded.";

/** Every task entry of a ledger text: Map of id -> true when the task is OPEN (unchecked box, status not done/cancelled/archived). */
export function taskStates(text) {
  const src = text ?? "", parsed = new Map(tasksIn(src).map((t) => [t.line, t])), out = new Map();
  src.split(/\r?\n/).forEach((line, i) => {
    const m = ENTRY.exec(line);
    if (!m) return;
    const open = m[1] === " " && !NOT_OPEN.has(String(parsed.get(i)?.fields.status || "open").toLowerCase());
    out.set(`#T${m[2]}`, out.get(`#T${m[2]}`) || open);
  });
  return out;
}

/**
 * Compare two versions of one ledger. `before` null/empty (a new file) or with fewer than 4 tasks is not checked.
 * @returns {{ checked:boolean, total:number, lost:number, lostOpen:string[], wholesale:boolean, error:string|null, warning:string|null }}
 *   lostOpen: ids open in `before` and absent from `after` in any state. wholesale: more than half of all entries gone, at least 20,
 *   an open one among them (a sweep of closed and cancelled entries only is never a loss, whatever its size).
 */
export function bulkLoss(before, after, label = "the tasks ledger") {
  const was = taskStates(before), now = taskStates(after);
  const res = { checked: was.size >= LOSS_MIN_TASKS, total: was.size, lost: 0, lostOpen: [], wholesale: false, error: null, warning: null };
  if (!res.checked) return res;
  const gone = [...was.keys()].filter((id) => !now.has(id));
  res.lost = gone.length;
  res.lostOpen = gone.filter((id) => was.get(id));
  res.wholesale = res.lostOpen.length > 0 && gone.length >= LOSS_WHOLESALE_MIN && gone.length * 2 > was.size;
  const n = res.lostOpen.length;
  if (!n) return res;
  const list = `${res.lostOpen.slice(0, LOSS_LIST_MAX).join(", ")}${n > LOSS_LIST_MAX ? ` ... and ${n - LOSS_LIST_MAX} more` : ""}`;
  if (n > LOSS_MAX_OPEN || res.wholesale) {
    const what = n > LOSS_MAX_OPEN ? `loses ${n} open tasks (at most ${LOSS_MAX_OPEN} may leave in one change)${res.wholesale ? `, and ${gone.length} of its ${was.size} task entries in all` : ""}` : `loses ${gone.length} of its ${was.size} task entries (more than half), ${n} of them open`;
    res.error = `bulk loss of open tasks: ${label} ${what}. They are not closed or cancelled, they are gone: ${list}\n${LOSS_FIX}`;
  } else res.warning = `warning: ${label} loses ${n} open task(s) that are not closed or cancelled (${list}). Allowed (the limit is ${LOSS_MAX_OPEN} per change); restore them if this was not meant.`;
  return res;
}

function git(args, cwd) { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }); }

const isTasks = (f) => basename(f).toLowerCase() === "tasks.md";
/** Staged changes with rename detection: { st: "A"|"M"|"D"|"R"|..., file, from? } (`from` = the old path of a rename). */
export function stagedEntries(top) {
  const parts = git(["diff", "--cached", "--name-status", "-M", "-z"], top).split("\0"), out = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    const st = parts[i++][0];
    if (st === "R" || st === "C") out.push({ st, from: parts[i++], file: parts[i++] }); else out.push({ st, file: parts[i++] });
  }
  return out;
}

/**
 * Pre-commit: compare each staged tasks.md with HEAD. A brand-new file has nothing to lose. A DELETED tasks.md is compared as
 * "after = empty" (every open task in it is lost). A RENAMED file (old or new name tasks.md) is compared with its old path's
 * HEAD content, so a pure rename passes and a rename that also guts the file does not.
 * @returns {{ file:string, violations: object[], loss?: string, warning?: string }[]}
 */
export function checkStaged(repo, today = todayLocal()) {
  const top = git(["rev-parse", "--show-toplevel"], repo).trim();
  const show = (spec) => { try { return git(["show", spec], top); } catch { return null; } };
  const out = [];
  for (const e of stagedEntries(top)) {
    const renamed = e.st === "R", deleted = e.st === "D", from = renamed ? e.from : e.file;
    if (!isTasks(e.file) && !(renamed && isTasks(from))) continue;
    const after = deleted ? "" : show(`:${e.file}`);
    if (after === null) continue; // unmerged or unreadable index entry: git itself stops that commit
    const before = show(`HEAD:${from}`); // null: a new file, everything in it is new
    const v = deleted || !isTasks(e.file) ? [] : newViolations(before ?? "", after, today);
    const label = deleted ? `${e.file} (deleted)` : renamed ? `${e.file} (renamed from ${from})` : e.file;
    const loss = bulkLoss(before, after, label);
    if (v.length || loss.error || loss.warning) out.push({ file: e.file, violations: v, ...(loss.error ? { loss: loss.error } : {}), ...(loss.warning ? { warning: loss.warning } : {}) });
  }
  return out;
}

const USAGE = `usage: check-ledger.mjs <tasks.md> [...] [--warn] [--json] [--today YYYY-MM-DD]
       check-ledger.mjs --staged [--repo <dir>] [--warn] [--json] [--today YYYY-MM-DD]
  --help, -h: this text`;

function main(argv) {
  // Strict parse first: help and unknown flags exit before anything is read, run or written.
  const known = new Set(["--warn", "--json", "--staged", "--repo", "--today"]);
  if (argv.includes("--help") || argv.includes("-h")) { console.log(USAGE); return 0; }
  const unknown = argv.find((a, i) => a.startsWith("-") && !known.has(a) && !["--repo", "--today"].includes(argv[i - 1]));
  if (unknown !== undefined) { console.error(`unknown flag: ${unknown}
${USAGE}`); return 2; }
  let warn = false, json = false, staged = false, repo = process.cwd(), today = todayLocal();
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--warn") warn = true;
    else if (a === "--json") json = true;
    else if (a === "--staged") staged = true;
    else if (a === "--repo") repo = argv[++i];
    else if (a === "--today") today = argv[++i];
    else files.push(a);
  }
  if (staged) {
    const all = checkStaged(repo, today), bad = all.filter((b) => b.violations.length), lossy = all.filter((b) => b.loss);
    if (json) console.log(JSON.stringify({ ok: bad.length === 0 && lossy.length === 0, files: all }, null, 2));
    else {
      for (const b of bad) console.error(`ledger flow rule (D096, D098): ${b.file} adds violations:\n${formatViolations(b.violations).replace(/^/gm, "  ")}\n  ${EXAMPLE}`);
      for (const b of all) if (b.loss || b.warning) console.error(`ledger bulk-loss rule: ${b.loss || b.warning}`);
    }
    return lossy.length || (bad.length && !warn) ? 1 : 0; // --warn is the flow rule's backfill switch; it never relaxes a bulk loss
  }
  if (!files.length) { console.error(USAGE); return 2; }
  const result = files.map((f) => ({ file: f, ...checkText(readFileSync(resolve(f), "utf8"), today) }));
  const total = result.reduce((n, r) => n + r.violations.length, 0);
  if (json) console.log(JSON.stringify({ ok: total === 0, files: result }, null, 2));
  else {
    for (const r of result) {
      for (const v of r.violations) console.log(`${v.id} — ${v.problem}`);
      for (const w of r.warnings) console.log(`${w.id} — warning: ${w.problem}`);
    }
    if (total) console.log(`\n${total} violation(s). ${EXAMPLE}`);
  }
  return total && !warn ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
