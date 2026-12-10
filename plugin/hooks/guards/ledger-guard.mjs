// Ledger flow rule guard (D096, #T944): the project's tasks ledger (maple.config.json docs.tasks, plus the
// intent repo's [intentFolder/]tasks.md from desk.json or docs.intentRepo) may not gain a violation of the flow rule through a direct edit. Write / Edit / MultiEdit:
// the RESULTING content is validated and the call is denied when it adds a violation the file did not already have
// (pre-existing ones never block an unrelated edit, so the backfill period works). Bash / PowerShell: a redirect,
// tee, `sed -i` or Set-/Add-Content that writes the ledger cannot be validated before it runs, so it is refused and
// the session is pointed at task.mjs (which validates) or the Edit tool. `node task.mjs ...` itself is not a write
// target in the command line, so it passes. Close rule (text level only): an edit that flips an open task to done without
// `landed: <sha>` (or `evidence: none` + `why:`) on that task is refused with the message task.mjs prints; git ancestry is
// checked only by task.mjs, and tasks already closed are never re-checked. Bulk-loss rule: a Write/Edit/MultiEdit whose result makes more
// than 3 open tasks vanish from the ledger (or guts it) is denied, in warn mode too (no override); 1-3 lost open tasks pass with a warning. Mode: maple.config.json hooks.ledgerGuard off | warn | deny (default deny).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import process from "node:process";
import { EXAMPLE, bulkLoss, formatViolations, newViolations } from "../../scripts/docs/check-ledger.mjs";
import { closeRefusal, newCloseProblems } from "../../scripts/docs/lib/close-evidence.mjs";
import { intentLedgerPath } from "../../scripts/docs/lib/intent.mjs";
import { isAbsPath, normPath } from "./shell.mjs";
import { realish } from "./write-scope-guard.mjs";

const WIN = process.platform === "win32";
const key = (p) => { const n = normPath(p); return WIN ? n.toLowerCase() : n; };
const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const PS_WRITERS = new Set(["set-content", "add-content", "out-file", "clear-content"]);

function ledgerFiles(ctx) {
  const conf = ctx.config();
  if (!conf?.root) return [];
  const out = [resolve(conf.root, conf.cfg?.docs?.tasks || "docs/tasks.md")];
  const intent = intentLedgerPath(conf.root, "tasks");
  if (intent) out.push(intent);
  return out.map((f) => key(realish(f)));
}

const isLedger = (target, base, files) => {
  if (typeof target !== "string" || !target.trim() || /[$`%]/.test(target)) return false;
  const abs = isAbsPath(target) ? target : resolve(base, target);
  return files.includes(key(realish(isAbsolute(abs) || isAbsPath(abs) ? normPath(abs) : abs)));
};

function modeOf(ctx) {
  const m = ctx.config()?.cfg?.hooks?.ledgerGuard;
  return typeof m === "string" && ["off", "warn", "deny"].includes(m.toLowerCase()) ? m.toLowerCase() : "deny";
}

function resulting(ctx, file) {
  const i = ctx.input ?? {};
  if (ctx.tool === "Write") return typeof i.content === "string" ? i.content : null;
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  let text = readFileSync(file, "utf8");
  const edits = ctx.tool === "MultiEdit" ? i.edits : [{ old_string: i.old_string, new_string: i.new_string, replace_all: i.replace_all }];
  if (!Array.isArray(edits)) return null;
  for (const e of edits) {
    if (typeof e?.old_string !== "string" || typeof e?.new_string !== "string" || !e.old_string) return null;
    if (!text.includes(e.old_string)) return null; // the tool itself will fail this edit
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}

export function check(ctx) {
  const mode = modeOf(ctx);
  if (mode === "off") return undefined;
  const files = ledgerFiles(ctx);
  if (!files.length) return undefined;
  const verdict = (reason) => (mode === "deny" ? { deny: reason } : { warn: `${reason} (warn mode: allowed)` });
  if (FILE_TOOLS.has(ctx.tool)) {
    const target = ctx.input?.file_path;
    if (!isLedger(target, ctx.cwd, files)) return undefined;
    const file = resolve(ctx.cwd, target);
    const after = resulting(ctx, file);
    if (after === null) return undefined;
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const loss = bulkLoss(existsSync(file) ? before : null, after, "this write");
    if (loss.error) return { deny: `Ledger write blocked: ${loss.error}` }; // never downgraded by warn mode
    const added = newViolations(before, after, process.env.MAPLE_TODAY || undefined);
    const closes = newCloseProblems(before, after);
    const closeText = closes.map((c) => closeRefusal(c.id, c.problem)).join("\n");
    if (!added.length) return closes.length ? verdict(`Ledger write blocked: ${closeText}\nOr put the field in the same edit.`) : loss.warning ? { warn: `Ledger bulk-loss rule: ${loss.warning}` } : undefined;
    return verdict(`Ledger write blocked (flow rule D096, owner-session rule D098): this edit adds ${added.length} violation(s) to the tasks ledger:\n${formatViolations(added)}\n${EXAMPLE}. Fix the text of the edit, or use \`node plugin/scripts/docs/task.mjs set|add\`.${closes.length ? `\n${closeText}` : ""}`);
  }
  if (ctx.tool !== "Bash" && ctx.tool !== "PowerShell") return undefined;
  for (const seg of ctx.segments()) {
    const base = seg.cd ? resolve(ctx.cwd, String(seg.cd)) : ctx.cwd;
    const targets = seg.words.filter((w) => w.redir === ">" && !w.sub).map((w) => w.text);
    const plain = seg.args.filter((a) => !a.sub && !a.text.startsWith("-"));
    if (seg.verb === "tee") targets.push(...plain.map((a) => a.text));
    if (seg.verb === "sed" && seg.args.some((a) => /^(-[a-z]*i|--in-place)/.test(a.text))) targets.push(...plain.map((a) => a.text));
    if (PS_WRITERS.has(seg.verb)) targets.push(...plain.map((a) => a.text));
    if (targets.some((t) => isLedger(t, base, files))) {
      return verdict("Ledger write blocked (flow rule D096, owner-session rule D098): a shell write to the tasks ledger cannot be validated before it runs. Use `node plugin/scripts/docs/task.mjs add|set|done` (it validates), or the Edit tool (the resulting content is validated).");
    }
  }
  return undefined;
}
