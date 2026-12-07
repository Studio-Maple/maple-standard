// Guard: worktree placement (D055/D065). `git worktree add <path>` is allowed only when the resolved path
// is a direct slot under <main-root>/.worktrees/ or <main-root>/.claude/worktrees/ and not inside another
// linked worktree. Sibling `<repo>-wt` dirs and worktrees nested in worktrees are denied. When the path
// cannot be resolved statically ($VAR, substitution) or the main root is unknown, warn and allow.
//
// Teardown (D012, D090 incident 2026-12-07 in MapleWork): a worktree holds node_modules junctions/symlinks into the
// MAIN checkout, and `git worktree remove --force` / `rm -rf` / `Remove-Item -Recurse -Force` / `rmdir /s` FOLLOW NTFS
// junctions - one forced remove of the `_land` worktree deleted the main checkout's node_modules and ~7k root files.
// So, fail closed (also through `bash -c` / `pwsh -Command` wrappers):
//   - `git worktree remove --force|-f` is denied for any target under .worktrees/, .claude/worktrees/, a `_land` /
//     `_heavy-*` worktree, the configured worktrees.root, a target that holds or is a link, or one that cannot be
//     resolved statically. A non-force remove is denied only when the target actually holds a link.
//   - a recursive delete of a worktree slot (or the container, or `*` inside a slot) is denied.
// The safe path is /wt-reap or maple-reap.sh (maple_remove_worktree: strips every link, proves none remain, then removes).
//
// main root = parent of `git rev-parse --git-common-dir` (the only spawn here, and only for
// `git worktree add`).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { findLinks, rootState } from "../../scripts/agent-wt/link-walk.mjs";
import { recursiveDelete } from "./link-guard.mjs";
import { gitInfo, inspectableArgs, isAbsPath, isDataOnly, normPath, parseShell } from "./shell.mjs";

const VALUE_FLAGS = new Set(["-b", "-B", "--reason"]);

/** Main checkout root for a repo directory, or null (bare repo / not a repo). */
export function mainRootOf(dir) {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--git-common-dir"], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  const common = normPath(resolve(dir, r.stdout.trim()));
  if (!common.endsWith("/.git")) return null;
  return common.slice(0, -"/.git".length);
}

/** Where `path` sits relative to the allowed worktree roots. */
export function classifyWorktreePath(path, mainRoot) {
  const p = normPath(path).toLowerCase();
  const main = mainRoot.toLowerCase();
  for (const sub of [".worktrees", ".claude/worktrees"]) {
    const base = `${main}/${sub}`;
    if (p === base) return { ok: false, why: `${sub} itself is the container, not a worktree` };
    if (p.startsWith(`${base}/`)) {
      const rest = p.slice(base.length + 1);
      if (rest.includes("/")) return { ok: false, why: "inside another worktree (nested worktrees are denied)" };
      return { ok: true };
    }
  }
  return { ok: false, why: "outside <main-root>/.worktrees/ and <main-root>/.claude/worktrees/" };
}

const SHELL_WRAPPERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "pwsh", "powershell", "cmd"]);

/** Segments of the command plus the ones inside `bash -c "..."` / `pwsh -Command "..."` / `cmd /c "..."` wrappers. */
export function expandedSegments(ctx, segs = ctx.segments(), depth = 0) {
  const out = [];
  for (const seg of segs) {
    out.push(seg);
    if (depth >= 3 || !SHELL_WRAPPERS.has(seg.verb)) continue;
    const words = seg.args.map((w) => w.text);
    const i = words.findIndex((w) => /^(-c|-lc|-ec|-command|\/\/?c|\/\/?k)$/i.test(w));
    if (i < 0 || i + 1 >= words.length) continue;
    const inner = words.slice(i + 1).join(" ");
    const innerShell = seg.verb === "pwsh" || seg.verb === "powershell" ? "powershell" : seg.verb === "cmd" ? "powershell" : "bash";
    const innerSegs = parseShell(inner, innerShell).map((s) => ({ ...s, cd: s.cd ?? seg.cd }));
    out.push(...expandedSegments(ctx, innerSegs, depth + 1));
  }
  return out;
}

const SAFE_HINT = "Use the safe removal instead: /wt-reap (maple-reap.sh), or maple_remove_worktree from maple-lib.sh - it unlinks every junction/symlink, proves none remain, and only then removes the worktree. Never a plain recursive delete (D012).";

/** True when `p` (normalised, lower-cased) is inside a worktrees dir (any depth), or is a land/heavy integration worktree. */
function isWorktreePath(p, extraRoots) {
  if (/(^|\/)\.worktrees(\/|$)|(^|\/)\.claude\/worktrees(\/|$)/.test(p)) return true;
  if (/(^|\/)(_land|_heavy-[^/]*)(\/|$)/.test(p)) return true;
  return extraRoots.some((r) => p === r || p.startsWith(`${r}/`));
}

/** True when `p` IS a worktree slot, a worktrees container, or a land/heavy worktree (not something inside one). */
function isWorktreeSlotOrContainer(p, extraRoots) {
  if (/(^|\/)\.worktrees(\/[^/]+)?$|(^|\/)\.claude\/worktrees(\/[^/]+)?$/.test(p)) return true;
  if (/(^|\/)(_land|_heavy-[^/]*)$/.test(p)) return true;
  return extraRoots.some((r) => p === r || dirname(p) === r);
}

function configuredRoots(ctx, base) {
  const r = ctx.config().cfg?.worktrees?.root;
  if (typeof r !== "string" || !r) return [];
  return [normPath(isAbsPath(r) ? r : resolve(base, r)).toLowerCase()];
}

function linkState(abs) {
  const p = normPath(abs);
  const state = rootState(p);
  if (state === "link") return { link: p };
  if (state !== "dir") return {};
  const { links } = findLinks(p);
  return links.length ? { link: links[0], count: links.length } : {};
}

function checkRemove(ctx, seg, g, args) {
  const rest = args.slice(1).map((a) => a.text);
  const force = rest.some((t) => t === "--force" || /^-[a-z]*f[a-z]*$/i.test(t) && !t.startsWith("--"));
  const target = args.slice(1).find((a) => !a.text.startsWith("-"));
  if (!target) return undefined;
  const base = g.dir ? resolve(seg.cd || ctx.cwd, g.dir) : seg.cd || ctx.cwd;
  const shown = `git worktree remove${force ? " --force" : ""} ${target.text}`;
  const unresolved = target.sub || /[$%*?]/.test(target.text) || target.text.startsWith("~");
  if (unresolved) {
    if (!force) return undefined;
    return { deny: `BLOCKED (worktree-guard): \`${shown}\` - the path cannot be resolved statically, so it cannot be proven link-free; a forced remove FOLLOWS junctions into the main checkout (D012, incident 2026-12-07). ${SAFE_HINT}` };
  }
  const abs = isAbsPath(target.text) ? target.text : resolve(base, target.text);
  const lower = normPath(abs).toLowerCase();
  const wtish = isWorktreePath(lower, configuredRoots(ctx, base));
  const ls = existsSync(normPath(abs)) ? linkState(abs) : {};
  if (ls.link) {
    return { deny: `BLOCKED (worktree-guard): \`${shown}\` - ${ls.link} is a junction/symlink${ls.count > 1 ? ` (and ${ls.count - 1} more)` : ""} inside the worktree. git's recursive delete follows junctions on Windows and wipes the TARGET (the main checkout's node_modules and files; incident 2026-12-07). ${SAFE_HINT}` };
  }
  if (force && wtish) {
    return { deny: `BLOCKED (worktree-guard): \`${shown}\` - \`--force\` on a worktree path is denied: worktrees hold node_modules junctions into the main checkout and a forced remove follows them (D012, incident 2026-12-07: ~7k files of the main checkout deleted). ${SAFE_HINT}` };
  }
  return undefined;
}

function checkDelete(ctx, seg) {
  if (isDataOnly(seg)) return undefined;
  const base = seg.cd ? (isAbsPath(seg.cd) || /^[a-z]:/i.test(seg.cd) ? seg.cd : resolve(ctx.cwd, seg.cd)) : ctx.cwd;
  const roots = configuredRoots(ctx, base);
  for (const t of recursiveDelete(seg, normPath(base)) ?? []) {
    const segs = t.path.split("/");
    const g = segs.findIndex((s) => /[*?[]/.test(s));
    const fixed = (g < 0 ? segs : segs.slice(0, g)).join("/").toLowerCase();
    if (!isWorktreeSlotOrContainer(fixed, roots)) continue;
    return { deny: `BLOCKED (worktree-guard): recursive delete of \`${t.raw}\` - that is a git worktree (or the worktrees dir). Worktrees hold node_modules junctions into the MAIN checkout and rm -rf / Remove-Item -Recurse / rmdir /s follow them on Windows, deleting the main checkout's files (D012, incident 2026-12-07). ${SAFE_HINT}` };
  }
  return undefined;
}

export function check(ctx) {
  for (const seg of expandedSegments(ctx)) {
    const del = checkDelete(ctx, seg);
    if (del) return del;
    const g = gitInfo(seg);
    if (!g || g.sub !== "worktree") continue;
    const args = inspectableArgs(seg).filter((a) => g.args.includes(a));
    if (args[0]?.text === "remove") {
      const v = checkRemove(ctx, seg, g, args);
      if (v) return v;
      continue;
    }
    if (args[0]?.text !== "add") continue;
    let target = null;
    for (let n = 1; n < args.length; n++) {
      const t = args[n].text;
      if (VALUE_FLAGS.has(t)) { n++; continue; }
      if (t.startsWith("-")) continue;
      target = args[n];
      break;
    }
    if (!target) continue;
    const base = g.dir ? resolve(seg.cd || ctx.cwd, g.dir) : seg.cd || ctx.cwd;
    if (target.sub || /[$%]/.test(target.text)) {
      return { warn: `worktree-guard: could not resolve the worktree path "${target.text}" statically; it must be under <main-root>/.worktrees/.` };
    }
    const abs = isAbsPath(target.text) && !target.text.startsWith("~") ? target.text : resolve(base, target.text);
    const main = mainRootOf(base);
    if (!main) return { warn: "worktree-guard: could not determine the main checkout root; the worktree must be under <main-root>/.worktrees/." };
    const verdict = classifyWorktreePath(abs, main);
    if (!verdict.ok) {
      return {
        deny:
          `BLOCKED (worktree-guard): \`git worktree add ${target.text}\` — ${verdict.why}. Worktrees live ONLY at ${main}/.worktrees/<slug> (D055); ` +
          "use /wt-start, which creates them in the right place. Never a sibling `<repo>-wt` directory, never inside another worktree.",
      };
    }
  }
  return undefined;
}
