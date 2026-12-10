// Guard: the per-session message inbox belongs to the desktop app and the desk (#T48). Always enforce.
//
// Every Claude Code session on the machine has a local inbox: a named pipe `\\.\pipe\LOCAL\cc-msg-<hex>` (a unix
// socket with cc-msg in its name on POSIX), a session map `<config dir>/sessions/<pid>.json`, and a per-session
// token file `<config dir>/sessions/<pid>.<hash>.key`. The config dir is CLAUDE_CONFIG_DIR or ~/.claude.
// An agent that can read a key or write a pipe can speak as the owner to another session. Agents reach another
// session through SendMessage (not a shell/file tool call, unaffected).
//
// Denied:
//   - Read | Write | Edit | MultiEdit | NotebookEdit | Glob | Grep on a path under <config dir>/sessions (any path
//     spelling: ~, $HOME, %USERPROFILE%, $env:USERPROFILE, CLAUDE_CONFIG_DIR, either slash, any case; relative
//     paths resolve against the cwd or the `cd` of an earlier segment), a `*.key` file under the config dir, or a
//     recursive Grep over the whole config dir.
//   - Bash | PowerShell (and MCP shells): any command whose words (args, redirect targets, interpreter code) name
//     such a path, whatever the verb (cat, type, Get-Content, cp, copy, robocopy, xcopy, node -e, python -c, ...);
//     `find ... -exec`; copying the whole config dir; a variable assigned the sessions path; and anything that
//     opens a cc-msg pipe: `cc-msg-<hex>`, `\\.\pipe\LOCAL\cc-msg*`, [System.IO.Pipes], net.connect /
//     createConnection near a pipe or .sock path, a bare `cc-msg` inside interpreter code.
// Allowed: listing the sessions dir by NAME (ls, dir, Get-ChildItem, find without -exec) when nothing in the same
// pipeline can read the names back as files; text that merely MENTIONS the strings (git messages, echo text,
// heredoc bodies, grep/rg/Select-String patterns, `grep cc-msg docs/`, a doc named cc-msg-notes.md).
// Known miss: a script that builds the path or pipe name at runtime (concatenation, os.homedir() + parts, env
// indirection) is invisible to command-text rules.
import { inspectableArgs, isDataOnly } from "./shell.mjs";

const MESSAGE =
  "BLOCKED (session-inbox-guard, #T48): session inbox keys and pipes are for the desktop app and the desk only; use SendMessage to reach another session.";

const CD_VERBS = new Set(["cd", "set-location", "sl", "chdir", "pushd"]);
const LIST_VERBS = new Set(["ls", "dir", "ll", "la", "gci", "get-childitem", "tree", "test-path", "exa", "eza", "lsd", "find"]);
const FIND_ACTIONS = /^-(exec|execdir|ok|okdir|delete|fprint\w*|fls)$/i;
const SAFE_PIPE = new Set(["sort", "sort-object", "uniq", "wc", "head", "tail", "grep", "egrep", "fgrep", "rg", "select-object", "select", "where-object", "where", "?", "measure-object", "measure", "format-table", "ft", "format-list", "fl", "out-string", "out-host", "cut", "tr", "nl", "findstr"]);
const READS_CONTENT = /get-content|\bgc\b|\bcat\b|\btype\b|readall|\bopen|select-string|\bsls\b|filehash|\bcopy/i;
const GREP_VERBS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "findstr", "sed"]);
const SLS_VERBS = new Set(["select-string", "sls"]);
const SLS_VALUE_FLAGS = /^-(path|literalpath|include|exclude|context|encoding|culture)$/i;
const COPY_VERBS = new Set(["cp", "copy", "xcopy", "robocopy", "copy-item", "cpi", "rsync", "tar", "zip", "7z", "7za", "compress-archive", "scp", "mv", "move", "move-item", "ditto"]);
const INTERPRETERS = new Set(["node", "nodejs", "deno", "bun", "python", "python3", "py", "ruby", "perl", "php", "bash", "sh", "zsh", "dash", "pwsh", "powershell", "cmd", "iex", "invoke-expression", "tsx"]);
const CODE_FLAG = /^(-c|-e|-p|-r|-command|-c|-encodedcommand|-ec|-enc|--eval|--print|\/c|\/k)$/i;
const ENC_FLAG = /^-(e|ec|enc|encodedcommand)$/i;

// What a pipe-opening command looks like, matched on lower-case text with backslashes turned into slashes.
const PIPE_STRONG =
  /cc-msg-(?:[0-9a-f]{4,}|[*?$<{%])|pipe\/[^\s]*cc-msg|local\/cc-msg|cc-msg[^\s]*\.sock|system\.io\.pipes|namedpipeclientstream|io\.pipes\./;
const CONNECT_CALL = /net\.connect|createconnection|net\.socket|socket\.af_unix|\bwin32pipe\b|\bwin32file\b|\bcreatefile\w*\(/;
const PIPE_NEARBY = /pipe|\.sock|cc-msg/;

/** Lower-case, forward slashes, home / config-dir variable spellings collapsed to `~` / `<cfg>`, msys drive forms, `//` and `/./` collapsed. */
function canon(t) {
  let s = String(t).toLowerCase().replace(/\\/g, "/");
  s = s.replace(/\$\{?env:(?:userprofile|home|homepath)\}?|\$\{(?:userprofile|home)\}|\$(?:userprofile|home)(?![a-z0-9_])|%(?:userprofile|homepath|home)%/g, "~");
  s = s.replace(/\$\{?env:claude_config_dir\}?|\$\{claude_config_dir[^}]*\}|\$claude_config_dir(?![a-z0-9_])|%claude_config_dir%/g, "<cfg>");
  s = s.replace(/\/cygdrive\/([a-z])\//g, "$1:/").replace(/\/mnt\/([a-z])\//g, "$1:/").replace(/(^|[^a-z0-9_.-])\/([a-z])\//g, "$1$2:/");
  return s.replace(/\/(?:\.\/)+/g, "/").replace(/\/{2,}/g, "/");
}

const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cfgDir = () => (process.env.CLAUDE_CONFIG_DIR ? canon(process.env.CLAUDE_CONFIG_DIR).replace(/\/+$/, "") : "");

/** Does canonical text name something under <config dir>/sessions (or a token / session-map file by name)? */
function pathHit(c) {
  if (!/sessions|\.key|\.claude|<cfg>|\/s[a-z]*[*?]/.test(c) && !cfgDir()) return false;
  const cfg = cfgDir();
  const roots = [esc(".claude"), esc("<cfg>")];
  if (cfg) roots.push(esc(cfg));
  const R = `(?:${roots.join("|")})`;
  return (
    new RegExp(`${R}/sessions(?![a-z0-9_.-])`).test(c) ||
    /\d+\.[0-9a-f]{4,}\.key(?![a-z0-9_])/.test(c) ||
    new RegExp(`${R}/[^\\s]*\\.key(?![a-z0-9_])`).test(c) ||
    new RegExp(`${R}/s[a-z]*[*?]`).test(c) ||
    /\.claude["'\s,+/]{1,8}sessions/.test(c) // path.join(home, '.claude', 'sessions')
  );
}

/** The config dir itself (`~/.claude`, `~/.claude/*`, `$CLAUDE_CONFIG_DIR`): reading it recursively reaches sessions/. */
function isRoot(c) {
  const cfg = cfgDir();
  return /(?:^|\/)\.claude(?:\/\*{0,2})?\/?$/.test(c) || /<cfg>(?:\/\*{0,2})?\/?$/.test(c) || (cfg && (c === cfg || c === `${cfg}/`));
}

const isAbs = (t) => /^(?:[a-z]:|\/|~|\\|\$|%|<cfg>)/i.test(t);

/** Both the word as written and, for a relative word, resolved against the directory it runs in. */
function variants(text, base) {
  const out = [canon(text)];
  if (base && !isAbs(text)) out.push(canon(`${base}/${text}`));
  return out;
}

function decodeEncoded(seg) {
  const out = [];
  seg.args.forEach((a, i) => {
    if (!ENC_FLAG.test(a.text) || !seg.args[i + 1]) return;
    try { out.push(Buffer.from(seg.args[i + 1].text, "base64").toString("utf16le")); } catch { /* not base64 */ }
  });
  return out;
}

/** Drop the pattern operand of grep/rg/sed/Select-String: it is a search string, never a path. */
function withoutPattern(seg, words) {
  const grep = GREP_VERBS.has(seg.verb);
  const sls = SLS_VERBS.has(seg.verb);
  if (!grep && !sls) return words;
  const out = [];
  let explicit = false;
  let skip = false;
  let prevFlag = false;
  let patternDone = false;
  for (const [i, w] of words.entries()) {
    const t = w.text;
    if (i === 0 && !w.redir) { out.push(w); continue; } // the verb itself
    if (skip) { skip = false; continue; }
    if (/^(-e|--regexp|-pattern|-p)$/i.test(t) && (sls || t.toLowerCase() !== "-p")) { skip = true; explicit = true; continue; }
    if (w.redir) { out.push(w); continue; }
    const flag = t.startsWith("-") || (seg.verb === "findstr" && /^\/[a-z](?::|$)/i.test(t));
    if (!flag && !explicit && !patternDone && !(sls && prevFlag)) { patternDone = true; prevFlag = false; continue; }
    prevFlag = sls && SLS_VALUE_FLAGS.test(t);
    out.push(w);
  }
  return out;
}

function codeWords(seg, words) {
  const out = [];
  words.forEach((w, i) => {
    const prev = words[i - 1]?.text ?? "";
    if (w.quoted || /\s/.test(w.text) || CODE_FLAG.test(prev) || w.redir) out.push(w.text);
  });
  return out;
}

function pipeSafe(seg, pipes) {
  return (pipes.get(seg.pipe) ?? []).every((o) => o === seg || (SAFE_PIPE.has(o.verb) && !READS_CONTENT.test(o.words.map((w) => w.text).join(" "))));
}

function deny() { return { deny: MESSAGE }; }

function checkPipeText(text, interp) {
  const l = String(text).toLowerCase().replace(/\\/g, "/");
  if (PIPE_STRONG.test(l)) return true;
  if (interp && (/cc-msg/.test(l) || (CONNECT_CALL.test(l) && PIPE_NEARBY.test(l)))) return true;
  return false;
}

function checkFileTool(ctx) {
  const { tool, input } = ctx;
  const cwd = ctx.cwd;
  const hit = (v) => typeof v === "string" && v && variants(v, cwd).some(pathHit);
  const cands = [];
  if (tool === "Grep" || tool === "Glob") {
    const p = input.path;
    const extra = tool === "Grep" ? input.glob : input.pattern;
    cands.push(p, extra);
    if (typeof extra === "string" && typeof p === "string") cands.push(`${p}/${extra}`);
    if (typeof extra === "string" && typeof p !== "string") cands.push(`${cwd}/${extra}`);
    if (tool === "Grep") {
      const where = typeof p === "string" && p ? p : cwd;
      const filtered = Boolean(input.type) || (typeof input.glob === "string" && input.glob);
      if (variants(where, cwd).some(isRoot) && !filtered) return deny(); // recursive content search of the whole config dir
    }
  } else {
    cands.push(input.file_path, input.notebook_path, input.path);
  }
  return cands.some(hit) ? deny() : undefined;
}

export function check(ctx) {
  const { tool } = ctx;
  if (tool !== "Bash" && tool !== "PowerShell") return checkFileTool(ctx);
  if (!ctx.command) return undefined;

  const segs = ctx.segments();
  const pipes = new Map();
  for (const s of segs) { if (!pipes.has(s.pipe)) pipes.set(s.pipe, []); pipes.get(s.pipe).push(s); }
  let interpreterSeen = false;

  for (const seg of segs) {
    if (CD_VERBS.has(seg.verb) || seg.verb === "git") continue;
    const interp = INTERPRETERS.has(seg.verb);
    if (interp) interpreterSeen = true;
    const data = isDataOnly(seg);
    let words = data ? seg.words.filter((w) => w.redir) : [seg.words[0], ...inspectableArgs(seg, { includeRedir: true })];
    words = withoutPattern(seg, words);
    const base = seg.cd ?? ctx.cwd;
    const texts = [...words.map((w) => w.text), ...Object.values(seg.env ?? {}), ...decodeEncoded(seg)];

    const listing = LIST_VERBS.has(seg.verb) && !(seg.verb === "find" && seg.args.some((a) => FIND_ACTIONS.test(a.text)));
    const pathBad = texts.some((t) => variants(t, base).some(pathHit));
    if (pathBad && !(listing && pipeSafe(seg, pipes))) return deny();

    const roots = texts.some((t) => variants(t, base).some(isRoot));
    if (roots) {
      if (listing && !pipeSafe(seg, pipes)) return deny();
      if (COPY_VERBS.has(seg.verb) || (seg.verb === "find" && seg.args.some((a) => FIND_ACTIONS.test(a.text)))) return deny();
      const recursive = seg.args.some((a) => /^-[a-z]*r[a-z]*$/i.test(a.text) || /^--recursive$/i.test(a.text) || /^-recurse$/i.test(a.text));
      const filtered = seg.args.some((a) => /^(--include|--glob|-g|--type|-t|-include|--exclude)/i.test(a.text));
      if (GREP_VERBS.has(seg.verb) && !filtered && (seg.verb === "rg" || seg.verb === "ag" || seg.verb === "ack" || recursive)) return deny();
    }

    if (!listing) {
      const code = interp ? codeWords(seg, words) : [];
      for (const t of texts) if (checkPipeText(t, false)) return deny();
      if (interp) { const joined = [...code, ...decodeEncoded(seg)].join(" "); if (checkPipeText(joined, true)) return deny(); }
    }
  }

  // heredoc / here-string bodies are dropped by the tokenizer: an interpreter may consume them, so scan the raw text
  if (interpreterSeen && /<<|@['"]/.test(ctx.command)) {
    if (pathHit(canon(ctx.command)) || checkPipeText(ctx.command, true)) return deny();
  }
  // `p=~/.claude/sessions` alone is an env-only statement the tokenizer drops: a variable holding the sessions path
  for (const m of ctx.command.matchAll(/(?:^|[;&|(\n]\s*)(?:export\s+|local\s+|readonly\s+)?[A-Za-z_]\w*=(\S+)/g)) {
    if (variants(m[1].replace(/^["']|["']$/g, ""), ctx.cwd).some(pathHit)) return deny();
  }
  return undefined;
}

/** On an internal error, still refuse anything that smells like the inbox. */
export function failClosed(ctx, why) {
  if (/cc-msg|[\\/]sessions[\\/]|\.claude[\\/]+sessions|\.key\b.*sessions/i.test(`${ctx.command ?? ""} ${ctx.input?.file_path ?? ""} ${ctx.input?.path ?? ""}`)) {
    return { deny: `${MESSAGE} (${why})` };
  }
  return undefined;
}
