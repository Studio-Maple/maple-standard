// Shell-side protection for the pre-deploy gate's approval surfaces, used by deploy-guard (D060):
//
//  1. exceptionWrite / shellExceptionHit: a shell command that WRITES one of the exception files (allowlist, decisions,
//     image-debt ledger, maple.config.json) is an `ask`, like the Write/Edit tools on the same files.
//  2. emergencyHit: the owner-only emergency override script (scripts/predeploy/emergency.mjs) is never run by a tool call (`deny`).
//
// Both are text matching on parsed segments (shell.mjs), so they stop the ordinary routes and the honest mistake, not a determined
// evasion (see docs/predeploy-gate.md). One reader classifier (prod-migration-guard `isReader`) serves this and the migration approval file.
//
// Path rule (exceptions): a word that looks like a path (no spaces, quotes, `$`, `;` ...) must RESOLVE to the exception file's exact
// repo path (relative to the segment's cwd / `cd` / `git -C`), so `other/predeploy-allowlist.json` and `docs/allowlist.md` never match.
// A word that is free text (a `node -e` program, a `bash -c` string, a sed script) is matched on the file's basename in any directory,
// because its paths cannot be resolved: conservative, and only ever reached for a segment that is not recognisably a reader.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitInfo, inspectableArgs, interpreterFed, isAbsPath, isDataOnly, normPath, parseShell } from "./shell.mjs";
import { SHELLS, SHELL_CMD_FLAGS, isReader, packageScript } from "./prod-migration-guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_SCRIPTS = normPath(join(HERE, "..", "..", "scripts")).toLowerCase();

const PKG_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const FREE = /[\s"'`;(){}$|&<>]/;
const GLOB = /[*?[]/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slash = (s) => String(s).replace(/\\/g, "/");

/** git subcommands that cannot put new content in the working tree (add/commit are the reviewed path; reset moves the index only). */
const GIT_TREE_READS = new Set(["diff", "log", "show", "status", "blame", "ls-files", "grep", "check-ignore", "rev-parse", "cat-file", "ls-tree", "diff-tree", "describe", "add", "commit", "reset"]);
const SCRIPT_READERS = new Set(["sed", "awk", "gawk"]);
const CP_VERBS = new Set(["cp", "copy", "copy-item", "cpi", "install", "rsync"]);
const FIND_WRITES = /^-(delete|exec|execdir|ok|okdir|fprint\w*|fls)$/;

// ---------------------------------------------------------------------------------------------- segments

const baseOfSeg = (seg, cwd) => (seg.cd ? (isAbsPath(seg.cd) ? seg.cd : `${cwd}/${seg.cd}`) : cwd);

/** The command text a wrapper segment runs: `bash -c "..."`, `pwsh -Command "..."` (also -EncodedCommand), `eval ...`, `iex ...`. */
function shellInner(seg, shell) {
  const isEval = seg.verb === "eval" || seg.verb === "invoke-expression" || seg.verb === "iex";
  if (!isEval && !SHELLS.has(seg.verb)) return null;
  const ps = /^(pwsh|powershell|cmd)$/.test(seg.verb) || seg.verb === "invoke-expression" || seg.verb === "iex" || (isEval && /^p/i.test(shell));
  const innerShell = ps ? "powershell" : "bash";
  if (isEval) return { text: seg.args.map((w) => w.text).join(" "), shell: innerShell };
  const i = seg.args.findIndex((w) => SHELL_CMD_FLAGS.test(w.text));
  if (i < 0 || i + 1 >= seg.args.length) return null;
  let text = seg.args.slice(i + 1).map((w) => w.text).join(" ");
  if (text === "-") return null; // `pwsh -Command -`: the code comes from stdin; the segment itself stays visible
  if (/^-(encodedcommand|ec)$/i.test(seg.args[i].text)) {
    try { text = Buffer.from(text, "base64").toString("utf16le"); } catch { /* keep the raw text */ }
  }
  return { text, shell: innerShell };
}

/** `pnpm --dir X run s` / `npm --prefix X run s` / `yarn --cwd X s`: the directory flag is not the script name (and it moves the project). */
function withoutDirFlag(seg, base) {
  const args = [];
  let dir = null;
  for (let n = 0; n < seg.args.length; n++) {
    const t = seg.args[n].text;
    const eq = /^--(dir|prefix|cwd)=(.*)$/.exec(t);
    if (eq) { dir = eq[2]; continue; }
    if (/^(--dir|--prefix|--cwd|-C)$/.test(t) && seg.args[n + 1]) { dir = seg.args[++n].text; continue; }
    args.push(seg.args[n]);
  }
  return { seg: { ...seg, args, cd: null }, base: dir ? (isAbsPath(dir) ? dir : `${base}/${dir}`) : base };
}

/**
 * Every segment the command runs, wrappers opened: `bash -c` / `pwsh -Command` / eval bodies replace the wrapper segment;
 * `npm|pnpm|yarn|bun run <script>` adds the package.json script body (the runner segment stays: its own words count too).
 * @returns {{ seg, base: string }[]}
 */
export function expandSegments(segs, shell, cwd, depth = 0) {
  const out = [];
  for (const seg of segs) {
    const base = baseOfSeg(seg, cwd);
    const inner = depth < 4 ? shellInner(seg, shell) : null;
    if (inner && inner.text) {
      out.push(...expandSegments(parseShell(inner.text, inner.shell), inner.shell, base, depth + 1));
      continue;
    }
    out.push({ seg, base });
    if (depth < 4 && PKG_RUNNERS.has(seg.verb)) {
      const run = withoutDirFlag(seg, base);
      const body = packageScript(run.seg, run.base);
      if (body) out.push(...expandSegments(parseShell(body.text, shell), shell, body.dir, depth + 1));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- matching

function globRe(leaf) {
  try { return new RegExp(`^${leaf.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")}$`, "i"); } catch { return null; }
}
const literalCount = (s) => s.replace(/[*?[\]]/g, "").length;

/**
 * Which target (`{ abs, dir, name }`, all lower-case, forward slashes) a word names, or null. Path-like words resolve against `base`;
 * a glob counts when its directory resolves to the target's and its leaf matches the target's name (and keeps `minLiterals` literal characters,
 * so `rm *` is not a hit); free text matches the name anywhere.
 */
export function mentions(text, targets, base, minLiterals = 4) {
  const t = slash(text);
  if (FREE.test(t)) {
    const low = t.toLowerCase();
    return targets.find((x) => new RegExp(`(^|[^\\w-])${esc(x.name)}(?![\\w.-])`).test(low)) ?? null;
  }
  const cands = [t];
  const eq = t.indexOf("=");
  if (eq >= 0) cands.push(t.slice(eq + 1));
  const col = t.lastIndexOf(":");
  if (col > 1) cands.push(t.slice(col + 1)); // `HEAD:path`, `ref:path`
  const resolveIn = (p) => normPath(isAbsPath(p) ? p : `${base}/${p}`).toLowerCase();
  for (const c of cands) {
    if (!c) continue;
    if (GLOB.test(c)) {
      const cut = c.lastIndexOf("/");
      const leaf = c.slice(cut + 1);
      const re = literalCount(leaf) >= minLiterals ? globRe(leaf) : null;
      if (!re) continue;
      const dir = resolveIn(cut < 0 ? "." : c.slice(0, cut) || "/");
      const hit = targets.find((x) => x.dir === dir && re.test(x.name));
      if (hit) return hit;
      continue;
    }
    const abs = resolveIn(c);
    const hit = targets.find((x) => x.abs === abs);
    if (hit) return hit;
  }
  return null;
}

/** A segment that only reads, apart from output redirects (judged by the caller). */
function passiveReader(seg, words) {
  if (isReader(seg, GIT_TREE_READS)) return true;
  if (SCRIPT_READERS.has(seg.verb)) return !words.some((w) => /^-[A-Za-z]*i|^--in-place/.test(w.text));
  if (seg.verb === "find") return !words.some((w) => FIND_WRITES.test(w.text));
  if (/^node(js)?$/.test(seg.verb)) return words.some((w) => /^(--check|-c)$/.test(w.text));
  return false;
}

// ---------------------------------------------------------------------------------------------- exception files

/** `node <plugin>/scripts/...` (or the run-latest launcher with a `scripts/...` path): the gate's own tooling, which writes these files only by design. */
function isPluginScript(seg, base) {
  if (!/^node(js)?$/.test(seg.verb)) return false;
  const a = seg.args.map((w) => w.text);
  const i = a.findIndex((t) => !t.startsWith("-"));
  if (i < 0) return false;
  if (/(^|[\\/])run-latest\.mjs$/i.test(a[i])) return /^scripts[\\/].+\.(mjs|cjs|js)$/i.test(a[i + 1] ?? "");
  const abs = normPath(isAbsPath(a[i]) ? a[i] : `${base}/${a[i]}`).toLowerCase();
  return abs.startsWith(`${PLUGIN_SCRIPTS}/`) && /\.(mjs|cjs|js)$/.test(abs);
}

/** git commands that put content in the working tree. Restoring from the index / HEAD is not one (it can only bring back the reviewed version). */
function gitWrites(g) {
  const a = g.args.map((w) => w.text);
  if (GIT_TREE_READS.has(g.sub)) return false;
  if (g.sub === "stash") return !["list", "show"].includes(a[0]);
  if (g.sub === "restore") return a.some((t) => /^(-s|--source(=.*)?|--theirs|--ours|-m|--merge|-p|--patch)$/.test(t));
  if (g.sub === "checkout") {
    if (a.some((t) => /^(--theirs|--ours|-m|--merge|-p|--patch)$/.test(t))) return true;
    const dd = a.indexOf("--");
    const before = (dd < 0 ? a : a.slice(0, dd)).filter((t) => !t.startsWith("-"));
    return dd >= 0 ? before.length > 0 : before.length > 1; // a ref (a source other than HEAD/index) names where the content comes from
  }
  return true; // rm, mv, apply, am, checkout-index, clean, ...
}

/** @returns the exception target this segment writes, or null. */
export function exceptionWrite(seg, base, targets) {
  for (const w of seg.words) if (w.redir === ">") { const hit = mentions(w.text, targets, base); if (hit) return hit; }
  if (isDataOnly(seg)) return null;
  const g = gitInfo(seg);
  const at = g?.dir ? (isAbsPath(g.dir) ? g.dir : `${base}/${g.dir}`) : base;
  const words = inspectableArgs(seg);
  const hits = words.map((w) => ({ w, t: mentions(w.text, targets, at) })).filter((x) => x.t);
  if (!hits.length) return null;
  if (g) return gitWrites(g) ? hits[0].t : null;
  if (SCRIPT_READERS.has(seg.verb)) { // a file operand is a read; the script text naming the file (`w file`, `print > file`) is not
    const inPlace = words.some((w) => /^-[A-Za-z]*i|^--in-place/.test(w.text));
    return (inPlace ? hits[0] : hits.find((h) => FREE.test(h.w.text)))?.t ?? null;
  }
  if (passiveReader(seg, words) || isPluginScript(seg, base)) return null;
  if (CP_VERBS.has(seg.verb)) { // only the destination is written
    const d = words.findIndex((w) => /^(-destination|-t|--target-directory)$/i.test(w.text));
    const dest = d >= 0 && words[d + 1] ? words[d + 1] : [...words].reverse().find((w) => !w.text.startsWith("-"));
    return dest ? mentions(dest.text, targets, at) : null;
  }
  return hits[0].t;
}

/** @returns the first exception target any segment of the command writes (wrappers opened), or null. */
export function shellExceptionHit(ctx, targets) {
  for (const { seg, base } of expandSegments(ctx.segments(), ctx.shell, ctx.cwd)) {
    const hit = exceptionWrite(seg, base, targets);
    if (hit) return hit;
  }
  return null;
}

/** Exception files as match targets: `{ rel, msg }[]` -> adds abs / dir / name for `root`. */
export function toTargets(list, root) {
  return list.map((t) => {
    const abs = normPath(`${root}/${t.rel}`).toLowerCase();
    return { ...t, abs, dir: abs.slice(0, abs.lastIndexOf("/")) || "/", name: abs.slice(abs.lastIndexOf("/") + 1) };
  });
}

// ---------------------------------------------------------------------------------------------- emergency override

export const EMERGENCY_NAME = "emergency.mjs";
const EMERGENCY_RE = /(^|[^\w.-])emergency\.mjs(?![\w.-])/i;
const EMERGENCY_SHAPED = /emerg[\w*?.[\]-]*\.mjs/i;

export const emergencyShaped = (command) => EMERGENCY_SHAPED.test(command);

function namesEmergency(text) {
  const t = slash(text);
  if (EMERGENCY_RE.test(t)) return true;
  if (FREE.test(t) || !GLOB.test(t)) return false;
  const leaf = t.slice(t.lastIndexOf("/") + 1);
  const re = literalCount(leaf) >= 6 ? globRe(leaf) : null;
  return Boolean(re && re.test(EMERGENCY_NAME));
}

/** True when a non-reading segment of the command (wrappers and package scripts opened) names emergency.mjs. */
export function emergencyHit(ctx) {
  const expanded = expandSegments(ctx.segments(), ctx.shell, ctx.cwd);
  // its CONTENT piped or redirected into an interpreter runs it as surely as naming it does (`cat emergency.mjs | node`, `node - < emergency.mjs`)
  if (interpreterFed(expanded.map((e) => e.seg), namesEmergency)) return true;
  for (const { seg } of expanded) {
    if (isDataOnly(seg)) continue;
    const words = inspectableArgs(seg, { includeRedir: true }).slice();
    const plain = words.filter((w) => w.redir !== ">");
    const outRedirNamesIt = seg.words.some((w) => w.redir === ">" && namesEmergency(w.text));
    if (!outRedirNamesIt && passiveReader(seg, plain)) continue;
    if ([seg.verb, ...words.map((w) => w.text)].some(namesEmergency)) return true;
  }
  return false;
}
