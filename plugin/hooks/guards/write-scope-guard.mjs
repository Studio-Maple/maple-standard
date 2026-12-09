// Guard for file-writing tools (Write | Edit | MultiEdit | NotebookEdit, plus Bash/PowerShell `>`, `>>`
// and `tee` targets): a session writes only inside its own project. All work stays in the project's repo
// (on its branch), never in the desktop app's shared notes folder or a sibling folder of the repo.
//
// Allowed: the repo root of the session's cwd — the parent of git's COMMON dir, so every worktree of the
// repo (<repo>/.worktrees/*, <repo>/.claude/worktrees/*) counts — the OS temp dirs (the scratchpad lives
// there), ~/.claude (memory, settings), and maple.config.json `hooks.writeAllow` entries (absolute, or
// relative to the config's directory), and a maple.config.json docs.intentRepo[/docs.intentFolder] (only that folder). A cwd outside any git repo has nothing to protect: allow.
//
// No git subprocess: the repo root is found by walking up to `.git` (a directory = main checkout; a file
// `gitdir: <common>/.git/worktrees/<n>` = linked worktree) and cached per cwd. Paths are compared after
// realpath of their nearest existing ancestor (expands 8.3 short names like ABCDEF~1) and, on Windows,
// case-insensitively with `/` and `\` unified. Anything unresolvable fails open.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { isAbsPath, normPath } from "./shell.mjs";
import { resolveIntent } from "../../scripts/docs/lib/intent.mjs";

const WIN = process.platform === "win32";
const rootCache = new Map();

const key = (p) => { const n = normPath(p); return WIN ? n.toLowerCase() : n; };
const within = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

/** realpath of the nearest existing ancestor + the not-yet-existing tail; falls back to the input. */
export function realish(p) {
  const tail = [];
  let cur = resolve(p);
  for (;;) {
    try { return join(realpathSync.native(cur), ...tail.reverse()); } catch { /* keep climbing */ }
    const up = dirname(cur);
    if (up === cur) return resolve(p);
    tail.push(basename(cur));
    cur = up;
  }
}

/** Repo root (parent of the git common dir) for `cwd`, or null when not inside a git repo. */
export function repoRootOf(cwd) {
  const start = realish(cwd);
  if (rootCache.has(start)) return rootCache.get(start);
  let found = null;
  for (let dir = start; ;) {
    const g = join(dir, ".git");
    if (existsSync(g)) {
      try {
        if (statSync(g).isDirectory()) { found = dir; break; }
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, "utf8"));
        const gitdir = m ? resolve(dir, m[1].trim()) : null;
        const wt = gitdir ? /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/i.exec(gitdir) : null;
        found = wt ? wt[1] : dir; // submodule / odd layout: this dir is the project
      } catch { found = null; }
      break;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const root = found ? realish(found) : null;
  rootCache.set(start, root);
  return root;
}

/** Dirs the project itself declares: absolute docs.* paths and the desk intentRepo, each as its repo root. */
function declaredDirs(conf, root) {
  const out = [];
  const add = (p, isDir) => { try { const d = isDir || (existsSync(p) && statSync(p).isDirectory()) ? p : dirname(p); out.push(d, repoRootOf(d) ?? d); } catch { /* skip */ } };
  const docs = conf?.cfg?.docs;
  // intentRepo / intentFolder are handled narrowly by configIntentDir (just the ledger folder, not its repo root).
  if (docs && typeof docs === "object") for (const [k, v] of Object.entries(docs)) if (k !== "intentRepo" && k !== "intentFolder" && typeof v === "string" && isAbsPath(v)) add(normPath(v));
  try {
    const desk = JSON.parse(readFileSync(join(conf?.root ?? root, ".maplelens", "desk.json"), "utf8"));
    if (typeof desk.intentRepo === "string" && desk.intentRepo) add(resolve(conf?.root ?? root, desk.intentRepo), true);
  } catch { /* no desk config */ }
  return out;
}

/** The config-declared intent ledger location (<intentRepo>[/<intentFolder>]) via the shared helper, or null. A desk.json
 *  intent is handled by declaredDirs (whole repo, as before). The dir is allowed as resolved, never widened to a repo root. */
function configIntentDir(conf, root) {
  try {
    const intent = resolveIntent(conf?.root ?? root); // desk first, as everywhere else
    return intent && intent.source === "config" ? intent.dir : null;
  } catch { return null; }
}

function allowedRoots(root, ctx) {
  const roots = [root, tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR, join(homedir(), ".claude")];
  if (!WIN) roots.push("/tmp");
  let conf = null;
  try { conf = ctx.config(); } catch { /* fail open on config trouble: just no extras */ }
  const base = conf?.root ?? root;
  const extra = conf?.cfg?.hooks?.writeAllow;
  if (Array.isArray(extra)) for (const e of extra) if (typeof e === "string" && e) roots.push(isAbsPath(e) ? e : resolve(base, e));
  for (const d of declaredDirs(conf, root)) roots.push(d);
  const intentDir = configIntentDir(conf, root);
  if (intentDir) roots.push(intentDir);
  return roots.filter(Boolean).flatMap((r) => { const rp = realish(r); return rp === r ? [key(r)] : [key(r), key(rp)]; });
}

function denyText(target, root) {
  const t = normPath(target);
  const where = /side-session-notes/i.test(t)
    ? "that is the desktop app's shared notes folder"
    : within(key(target), key(dirname(root))) ? "that is a sibling folder of the repo, not part of it" : "that is outside the project";
  return `Write blocked: ${t} — ${where}. All work stays inside the project's repo (${normPath(root)}): write it in your worktree/branch ` +
    `(e.g. docs/ or a folder in the repo) and commit it there. Temp files go in the OS temp dir / scratchpad. ` +
    `A deliberate exception: add the folder to maple.config.json hooks.writeAllow.`;
}

/** @returns {string|null} a deny reason when `target` (as given by the tool) may not be written. */
export function checkTarget(target, baseDir, ctx) {
  const sessionRoot = repoRootOf(ctx.cwd); // the SESSION's repo, even after a `cd` elsewhere in the command
  if (typeof target !== "string" || !target.trim()) return null;
  if (/[$`%]|\$\(|^\/dev\/|^nul$/i.test(target.trim())) return null; // unresolvable / device: cannot judge
  const abs = isAbsPath(target) ? target.replace(/^~(?=[\\/]|$)/, homedir()) : resolve(baseDir, target);
  const root = sessionRoot;
  if (!root) return null; // no repo, nothing to protect
  const real = key(realish(isAbsolute(abs) || isAbsPath(abs) ? normPath(abs) : abs));
  return allowedRoots(root, ctx).some((r) => within(real, r)) ? null : denyText(realish(abs), root);
}

/** off | warn | deny: env MAPLE_WRITE_GUARD (per session) beats maple.config.json hooks.writeGuard; default warn. */
export function modeOf(ctx) {
  const norm = (v) => (typeof v === "string" && ["off", "warn", "deny"].includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() : null);
  let cfgMode = null;
  try { cfgMode = norm(ctx.config()?.cfg?.hooks?.writeGuard); } catch { /* ignore */ }
  return norm(process.env.MAPLE_WRITE_GUARD) ?? cfgMode ?? "warn";
}

const FILE_TOOLS = { Write: "file_path", Edit: "file_path", MultiEdit: "file_path", NotebookEdit: "notebook_path" };

export function check(ctx) {
  const mode = modeOf(ctx);
  if (mode === "off") return undefined;
  const verdict = (reason) => (mode === "deny" ? { deny: reason } : { warn: `${reason} (warn mode: allowed; set hooks.writeGuard to "deny" to block)` });
  const field = FILE_TOOLS[ctx.tool];
  if (field) {
    const reason = checkTarget(ctx.input?.[field] ?? ctx.input?.file_path, ctx.cwd, ctx);
    return reason ? verdict(reason) : undefined;
  }
  if (ctx.tool !== "Bash" && ctx.tool !== "PowerShell") return undefined;
  for (const seg of ctx.segments()) {
    const base = seg.cd ? resolve(ctx.cwd, String(seg.cd)) : ctx.cwd;
    const targets = seg.words.filter((w) => w.redir === ">" && !w.sub).map((w) => w.text);
    if (seg.verb === "tee") for (const a of seg.args) if (!a.redir && !a.sub && !a.text.startsWith("-")) targets.push(a.text);
    for (const t of targets) {
      const reason = checkTarget(t, base, ctx);
      if (reason) return verdict(reason);
    }
  }
  return undefined;
}
