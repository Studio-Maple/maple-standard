# shellcheck shell=bash
# plugin/scripts/agent-wt/maple-lib.sh — shared helpers for the maple-standard
# parallel-agent worktree workflow (maple-start / maple-land / maple-preview /
# maple-reap). Ported + generalized from an adopter's project-specific worktree scripts
# (D085 / #T070 there) — this version reads every project-specific value from
# maple.config.json instead of hardcoding it, so the same scripts work in any
# adopting project.
#
# The model in one line: each parallel Claude session works in its OWN git
# worktree + ephemeral branch (named per `worktrees.namePattern`, default
# `agent/<slug>`); the ONLY path back to the target branch is `maple-land`,
# which holds a GLOBAL lock while it rebase -> gate -> pushes. The lock
# serializes both the git integration AND the gate command, so two sessions
# can never collide on the tree, the branch, or the gate.
#
# maple.config.json keys this file reads (all optional — sane defaults below).
# CANONICAL per docs/standard-architecture.md's schema (docs/decisions.md
# D002-D011; reconciled #T11 — this file used to invent its own flat
# `worktree.*` block, now retired in favor of the schema's `repo.*` /
# `worktrees.*` blocks, one key set, no aliases):
#   repo.remote                      default "origin"
#   repo.devBranch / repo.prodBranch target branch: devBranch if set (dual-
#                                     checkout, D008), else prodBranch, else
#                                     origin/HEAD's branch, else "main"
#   worktrees.root                   default ".worktrees" (inside the repo,
#                                     gitignored — see maple_ensure_gitignored)
#   worktrees.namePattern            default "agent/<slug>" — `<slug>` is
#                                     substituted; the branch prefix/suffix
#                                     are derived from this pattern, no
#                                     separate `branchPrefix` key anymore
#   worktrees.nodeModulesDirs        default ["."]  (dirs to junction-link node_modules from)
#   worktrees.envFiles               default []     (gitignored env files to hardlink)
#   worktrees.freshDepsCommand       default "npm ci"
#   worktrees.lock.ttlSeconds        default 900   (15min — stale-lock steal threshold. m5:
#                                     was 1800 against a 300s default wait — a crash between
#                                     mkdir and the meta write left the lock unstealable for up
#                                     to 30min while every waiting caller had already given up
#                                     at 5min. Halved rather than matched to waitSeconds exactly:
#                                     TTL also governs stealing from a genuinely slow-but-alive
#                                     holder (a real gate run "can be minutes"), so it can't drop
#                                     all the way to waitSeconds without risking preemption of a
#                                     live process; waitSeconds can't rise to meet TTL without
#                                     risking a Claude Code Bash call's own timeout firing first
#                                     (see below) — 900s narrows the abandoned-lock gap from 25min
#                                     to 10min under those two constraints instead of closing it.)
#   worktrees.lock.waitSeconds       default 300   (5min — total wait before giving up; kept
#                                     well under a typical Claude Code Bash call's own timeout,
#                                     which would otherwise fire first and leave the caller
#                                     with no clean "gave up" message at all)
#   worktrees.lock.pollSeconds       default 5
#
# Malformed maple.config.json (invalid JSON)? Every `maple_cfg` lookup below
# fails open to its default (never blocks the worktree flow), but prints a
# one-time warning pointing at the validator — see maple_check_config below.

set -euo pipefail

# ── config reader (shells out to node — required anyway for the plugin's own
# hooks, so this is not a new dependency). Missing config / missing node /
# missing key all fall back to the supplied default. ────────────────────────
maple_cfg() {
  # maple_cfg <dotted.path> <default>
  local path="$1" def="${2:-}" cfg="$MAPLE_REPO_ROOT/maple.config.json"
  if [ -f "$cfg" ] && command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      try {
        const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const keys = process.argv[2].split(".");
        let v = cfg;
        for (const k of keys) v = (v && typeof v === "object") ? v[k] : undefined;
        if (v === undefined || v === null) process.stdout.write(process.argv[3] || "");
        else if (typeof v === "object") process.stdout.write(JSON.stringify(v));
        else process.stdout.write(String(v));
      } catch { process.stdout.write(process.argv[3] || ""); }
    ' "$cfg" "$path" "$def"
  else
    printf '%s' "$def"
  fi
}

# maple_cfg_array <dotted.path> <default-single-item> — one item per line.
# Used for array-valued keys (nodeModulesDirs, envFiles).
maple_cfg_array() {
  local path="$1" def="${2:-}" cfg="$MAPLE_REPO_ROOT/maple.config.json"
  if [ -f "$cfg" ] && command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      try {
        const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const keys = process.argv[2].split(".");
        let v = cfg;
        for (const k of keys) v = (v && typeof v === "object") ? v[k] : undefined;
        if (Array.isArray(v)) { for (const x of v) process.stdout.write(String(x) + "\n"); }
        else if (process.argv[3]) process.stdout.write(process.argv[3] + "\n");
      } catch { if (process.argv[3]) process.stdout.write(process.argv[3] + "\n"); }
    ' "$cfg" "$path" "$def"
  elif [ -n "$def" ]; then
    printf '%s\n' "$def"
  fi
}

# ── paths ──────────────────────────────────────────────────────────────────
MAPLE_REPO_ROOT="$(git rev-parse --show-toplevel)"
MAPLE_COMMON_DIR="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
# The primary worktree is the one whose .git is a real dir (== COMMON_DIR's parent).
MAPLE_MAIN_ROOT="$(dirname "$MAPLE_COMMON_DIR")"
MAPLE_PROJECT_NAME="$(basename "$MAPLE_MAIN_ROOT")"

# ── logging (stderr, so stdout stays parseable) ──────────────────────────────
maple_log()  { printf '\033[36m[maple]\033[0m %s\n' "$*" >&2; }
maple_warn() { printf '\033[33m[maple] ! %s\033[0m\n' "$*" >&2; }
maple_die()  { printf '\033[31m[maple] \xe2\x9c\x97 %s\033[0m\n' "$*" >&2; exit 1; }
maple_ok()   { printf '\033[32m[maple] \xe2\x9c\x93 %s\033[0m\n' "$*" >&2; }

# ── machine-wide gate lock for a project's own gate command (docs/quality.md) ────────────────────────────
# A project whose ci.tiers.<tier> is its OWN script never goes through the plugin's ci-local.sh, so it never took a
# slot. Every place the plugin runs such a command goes through maple_run_gate instead of a bare eval.
# maple_gate_lock_script -> prints the path of machine-lock.mjs (this lib's plugin, else $CLAUDE_PLUGIN_ROOT); 1 if none.
maple_gate_lock_script() {
  local cand
  for cand in "$(dirname "${BASH_SOURCE[0]}")/../.." "${CLAUDE_PLUGIN_ROOT:-}"; do
    [ -n "$cand" ] && [ -f "$cand/scripts/gate/machine-lock.mjs" ] && { printf '%s\n' "$cand/scripts/gate/machine-lock.mjs"; return 0; }
  done
  return 1
}
# maple_gate_lock_require -> dies (before any work) when the lock cannot be taken: a gate is never run unlocked silently.
maple_gate_lock_require() {
  command -v node >/dev/null 2>&1 || maple_die "node not found: cannot take the machine-wide gate lock, so the gate is not run. Install node (or set MAPLE_GATE_LOCK=off knowingly: recorded debt)."
  maple_gate_lock_script >/dev/null || maple_die "plugin/scripts/gate/machine-lock.mjs not found: cannot take the machine-wide gate lock, so the gate is not run. Update the maple-standard plugin."
}
# maple_run_gate <label> <command string> -> runs the configured gate command under the lock, in the CURRENT directory,
# with stdout/stderr and the exit status exactly as `eval "$cmd"` had them (75 = no slot within MAPLE_GATE_LOCK_WAIT_SECONDS,
# the command was NOT run). Nested runs (MAPLE_GATE_LOCK_HELD) and MAPLE_GATE_LOCK=off are handled by the wrapper itself.
maple_run_gate() {
  local label="$1" cmd="$2" lock
  if ! command -v node >/dev/null 2>&1 || ! lock="$(maple_gate_lock_script)"; then
    printf '[maple] machine-wide gate lock unavailable (node or machine-lock.mjs missing): NOT running the gate unlocked.\n' >&2
    return 127
  fi
  node "$lock" run --label "$label" -- bash -c "$cmd"
}

# ── sandbox-safe sleep ───────────────────────────────────────────────────────
# The Claude Code Bash sandbox denies /usr/bin/sleep ("Permission denied"), which
# killed every wait loop. Try the binary; when it is denied, block on a read
# timeout over a private FIFO (bash builtin `read -t`); with no mkfifo either,
# a builtin spin until the clock passes (last resort, wastes a core but waits).
_MAPLE_SLEEP_FD=""
maple_sleep() {
  local secs="${1:-1}" f end
  if command sleep "$secs" 2>/dev/null; then return 0; fi
  if [ -z "$_MAPLE_SLEEP_FD" ]; then
    f="$(mktemp -u 2>/dev/null || printf '%s' "${TMPDIR:-/tmp}/maple-sleep.$$")"
    if mkfifo "$f" 2>/dev/null && exec {_MAPLE_SLEEP_FD}<>"$f" 2>/dev/null; then
      rm -f "$f" 2>/dev/null || true
    else
      _MAPLE_SLEEP_FD="none"
    fi
  fi
  if [ "$_MAPLE_SLEEP_FD" != "none" ]; then
    read -rt "$secs" -u "$_MAPLE_SLEEP_FD" || true
    return 0
  fi
  end=$(( $(printf '%(%s)T' -1) + ${secs%%.*} ))
  while [ "$(printf '%(%s)T' -1)" -lt "$end" ]; do :; done
  return 0
}

# ── config sanity (non-fatal — points at the validator, never blocks) ───────
# Malformed JSON makes every maple_cfg lookup above silently fall back to its
# default; that's fine for one bad key but confusing when the whole file is
# broken. Warn once per invocation so the failure isn't silent.
maple_check_config() {
  local cfg="$MAPLE_REPO_ROOT/maple.config.json"
  [ -f "$cfg" ] || return 0
  command -v node >/dev/null 2>&1 || return 0
  local validator="${CLAUDE_PLUGIN_ROOT:-$(dirname "$0")/../..}/scripts/validate-config.mjs"
  [ -f "$validator" ] || return 0
  if ! node "$validator" "$cfg" >/dev/null 2>&1; then
    maple_warn "maple.config.json has validation problems — run: node \"\$CLAUDE_PLUGIN_ROOT/scripts/validate-config.mjs\" (falling back to defaults for anything unreadable)"
  fi
}
maple_check_config

# worktrees.namePattern (canonical, default "agent/<slug>") replaces the old
# invented `worktree.branchPrefix` key — the branch name is the pattern with
# `<slug>` substituted; prefix/suffix around the placeholder are derived from
# it so a project can still customize e.g. a trailing suffix.
MAPLE_NAME_PATTERN="${MAPLE_NAME_PATTERN:-$(maple_cfg worktrees.namePattern 'agent/<slug>')}"
case "$MAPLE_NAME_PATTERN" in
  *'<slug>'*) : ;;
  *) maple_warn "worktrees.namePattern '$MAPLE_NAME_PATTERN' has no <slug> placeholder — falling back to 'agent/<slug>'"; MAPLE_NAME_PATTERN='agent/<slug>' ;;
esac
MAPLE_NAME_PREFIX="${MAPLE_NAME_PATTERN%%<slug>*}"
MAPLE_NAME_SUFFIX="${MAPLE_NAME_PATTERN##*<slug>}"

MAPLE_REMOTE="${MAPLE_REMOTE:-$(maple_cfg repo.remote origin)}"

_maple_default_target_branch() {
  # repo.devBranch (dual-checkout, D008) wins if set — that's the ongoing
  # integration branch; repo.prodBranch next (single-checkout); else detect
  # the remote's default branch; else "main".
  local dev prod; dev="$(maple_cfg repo.devBranch '')"; prod="$(maple_cfg repo.prodBranch '')"
  if [ -n "$dev" ]; then printf '%s' "$dev"; return; fi
  if [ -n "$prod" ]; then printf '%s' "$prod"; return; fi
  local head
  head="$(git symbolic-ref "refs/remotes/$MAPLE_REMOTE/HEAD" 2>/dev/null | sed "s#refs/remotes/$MAPLE_REMOTE/##")"
  printf '%s' "${head:-main}"
}
MAPLE_TARGET="${MAPLE_TARGET:-$(_maple_default_target_branch)}"

_maple_default_wt_root() {
  local cfgVal; cfgVal="$(maple_cfg worktrees.root '')"
  if [ -n "$cfgVal" ]; then
    case "$cfgVal" in
      /*|[A-Za-z]:*) printf '%s' "$cfgVal" ;;                       # absolute
      *) printf '%s/%s' "$MAPLE_MAIN_ROOT" "$cfgVal" ;;             # relative to repo root
    esac
    return
  fi
  printf '%s/.worktrees' "$MAPLE_MAIN_ROOT"
}
MAPLE_WT_ROOT="${MAPLE_WT_ROOT:-$(_maple_default_wt_root)}"

MAPLE_LOCK_DIR="$MAPLE_COMMON_DIR/maple-land.lock"
MAPLE_PREVIEW_NAME="_preview"

# Lock tuning — a full gate run can be minutes; generous TTL + wait. m5: TTL
# default reconciled with waitSeconds — see the header comment above.
MAPLE_LOCK_GRACE="${MAPLE_LOCK_GRACE:-120}"   # D066: a lock is never stolen from a live pid; this only covers a holder that died before writing its meta
MAPLE_LOCK_WAIT="${MAPLE_LOCK_WAIT:-$(maple_cfg worktrees.lock.waitSeconds 300)}"
MAPLE_LOCK_POLL="${MAPLE_LOCK_POLL:-$(maple_cfg worktrees.lock.pollSeconds 5)}"

# ── slug validation ──────────────────────────────────────────────────────────
maple_slug_validate() {
  local slug="$1"
  [ -n "$slug" ] || maple_die "empty slug. Usage: <cmd> <slug>"
  case "$slug" in
    *[!a-z0-9-]*) maple_die "slug '$slug' invalid — use lowercase letters, digits, hyphens only." ;;
  esac
  case "$slug" in
    -*|*-) maple_die "slug '$slug' must not start or end with a hyphen." ;;
  esac
}

maple_branch_for() { printf '%s%s%s' "$MAPLE_NAME_PREFIX" "$1" "$MAPLE_NAME_SUFFIX"; }
maple_dir_for()    { printf '%s/%s' "$MAPLE_WT_ROOT" "$1"; }

# Normalize a path to the SAME form `git worktree list --porcelain` prints,
# for STRING comparison only (never needed for filesystem calls — git-bash
# resolves either form transparently). On Windows, `git worktree list
# --porcelain` prints Windows-mixed form (`C:/Users/...`) while every path
# this script builds from `git rev-parse --git-common-dir` + `pwd` (see
# MAPLE_COMMON_DIR/MAPLE_MAIN_ROOT/MAPLE_WT_ROOT above) is POSIX form
# (`/c/Users/...`) — a prefix `case`/`==` match between the two silently
# never fires (BL-2: maple-reap.sh's worktree-list walk skipped every
# worktree, reporting "0 removed"). `cygpath -m` converts POSIX -> Windows-
# mixed; on non-Windows `cygpath` doesn't exist and paths are already one
# consistent POSIX form on both sides, so this is a no-op passthrough there.
maple_norm_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1" 2>/dev/null || printf '%s' "$1"
  else
    printf '%s' "$1"
  fi
}

# Is $1 a branch produced by worktrees.namePattern (i.e. an agent worktree
# branch)? If so, strip the pattern's prefix/suffix and print the slug.
maple_is_agent_branch() {
  case "$1" in
    "$MAPLE_NAME_PREFIX"*"$MAPLE_NAME_SUFFIX") return 0 ;;
    *) return 1 ;;
  esac
}
maple_slug_from_branch() {
  local b="${1#"$MAPLE_NAME_PREFIX"}"
  b="${b%"$MAPLE_NAME_SUFFIX"}"
  printf '%s' "$b"
}

# ── node_modules / env-file linking ──────────────────────────────────────────
# Windows note: git-bash `ln -s` on a DIRECTORY silently deep-copies (or
# leaves an empty dir) when MSYS winsymlinks isn't set — it does NOT create a
# working link. So on Windows we use a directory junction (`mklink /J`, no
# admin needed); on Unix a real symlink.
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) MAPLE_IS_WINDOWS=true ;;
  *)                    MAPLE_IS_WINDOWS=false ;;
esac

_maple_link_dir() {
  local src="$1" dst="$2"
  # If dst already exists as a LINK (re-link of an existing worktree, e.g.
  # maple-preview), remove the link itself first — deleters that follow
  # junctions (git's recursive delete does; rm behavior is MSYS-version-
  # dependent) would recurse into the TARGET (the main checkout's real
  # node_modules). rmdir/rm -f remove only the reparse point; the rm -rf
  # below then only ever sees a plain leftover dir.
  if $MAPLE_IS_WINDOWS; then
    cmd //c rmdir "$(cygpath -w "$dst")" >/dev/null 2>&1 || true
  elif [ -L "$dst" ]; then
    rm -f "$dst" 2>/dev/null || true
  fi
  rm -rf "$dst" 2>/dev/null || true
  if $MAPLE_IS_WINDOWS; then
    cmd //c mklink //J "$(cygpath -w "$dst")" "$(cygpath -w "$src")" >/dev/null 2>&1
  else
    ln -s "$src" "$dst" 2>/dev/null
  fi
}

# maple.config.json worktrees.nodeModulesDirs — dirs (relative to repo root)
# whose node_modules gets junction-linked from the main checkout into a new
# worktree. Default: just the repo root itself.
maple_link_node_modules() {
  local wt="$1" d src dst
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    src="$MAPLE_MAIN_ROOT/$d/node_modules"
    dst="$wt/$d/node_modules"
    [ -d "$src" ] || continue
    [ -d "$wt/$d" ] || continue
    if _maple_link_dir "$src" "$dst"; then
      maple_log "linked $d/node_modules -> main"
    else
      maple_warn "could not link $d/node_modules (try --fresh-deps?)"
    fi
  done < <(maple_cfg_array worktrees.nodeModulesDirs '.')
}

# Deps for the land (integration) worktree. A junction/symlink node_modules is fast but pnpm
# REJECTS it in a workspace ("workspace hoist directory is not a real directory", then
# ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH; #T24), so the gate could never run there.
# Mode (maple.config.json worktrees.landDeps):
#   auto (default)  pnpm workspace (pnpm-workspace.yaml at the root) -> real install; else link
#   link            always the junction (old behaviour)
#   install         always a real install
# Install command: worktrees.landInstallCommand, default
# "pnpm install --frozen-lockfile --prefer-offline" (frozen: gate the lockfile as committed;
# offline-first: the shared store makes it cheap). A failed install is fatal: no deps means
# no honest gate, and the gate is never skipped.
maple_land_deps_mode() { # <worktree> -> link|install
  local wt="$1" mode
  mode="$(maple_cfg worktrees.landDeps auto)"
  case "$mode" in
    link|install) printf '%s' "$mode" ;;
    *) if [ -f "$wt/pnpm-workspace.yaml" ]; then printf install; else printf link; fi ;;
  esac
}

maple_prepare_land_deps() { # <worktree>
  local wt="$1" cmd
  if [ "$(maple_land_deps_mode "$wt")" = install ]; then
    cmd="$(maple_cfg worktrees.landInstallCommand 'pnpm install --frozen-lockfile --prefer-offline')"
    maple_log "land worktree: real install instead of a node_modules link ($cmd)"
    ( cd "$wt" && eval "$cmd" ) >&2 || maple_die "dependency install failed in the land worktree ($cmd). Nothing landed; the gate cannot run without deps. Fix it (or set worktrees.landInstallCommand) and re-run."
  else
    maple_link_node_modules "$wt"
  fi
}

# maple.config.json worktrees.envFiles — gitignored env files (relative to
# repo root) a worktree needs but doesn't get on checkout. Default: none —
# projects with a dev server / build that needs local env vars should set
# this (e.g. [".env.local"]).
maple_link_env_files() {
  local wt="$1" f src dst
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    src="$MAPLE_MAIN_ROOT/$f"; dst="$wt/$f"
    [ -f "$src" ] || continue
    [ -e "$dst" ] && continue          # never clobber an existing worktree env file
    [ -d "$(dirname "$dst")" ] || continue
    if $MAPLE_IS_WINDOWS; then
      cmd //c mklink //H "$(cygpath -w "$dst")" "$(cygpath -w "$src")" >/dev/null 2>&1 \
        && maple_log "linked $f -> main" || maple_warn "could not link env $f"
    else
      ln -s "$src" "$dst" 2>/dev/null && maple_log "linked $f -> main" || maple_warn "could not link env $f"
    fi
  done < <(maple_cfg_array worktrees.envFiles '')
}

# Remove node_modules junctions before deleting a worktree. CRITICAL on
# Windows: `rm -rf` through a junction would recurse into and DELETE the main
# checkout's real node_modules. `rmdir` on a junction removes only the link.
maple_unlink_node_modules() {
  local wt="$1" d dst
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    dst="$wt/$d/node_modules"
    [ -e "$dst" ] || continue
    if $MAPLE_IS_WINDOWS; then
      cmd //c rmdir "$(cygpath -w "$dst")" >/dev/null 2>&1 || true
    else
      [ -L "$dst" ] && rm -f "$dst" || true
    fi
  done < <(maple_cfg_array worktrees.nodeModulesDirs '.')
}

# ── generic: ensure an entry is gitignored ──────────────────────────────────
# MJ-7: originally written for .loop-state/ only (loop-state-gitignore was
# dev-burner.md prose — a manual grep + append instruction Claude followed at
# orchestrator step 1); a loop run STANDALONE under plain `/loop` (never
# through /dev-burner) skipped it entirely, so its `git add -A` could stage
# .loop-state/*.json scratch files. Generalized so the worktree-creation path
# (maple-start.sh) can self-heal `.worktrees/` into .gitignore the same way,
# without duplicating this hard-won correctness logic. Sourced by every
# agent-wt script AND every loop command file (all of them already
# `. maple-lib.sh` at their own step 0), so calling this covers every path.
# Idempotent — only appends if the entry's line is genuinely missing; never
# touches .gitignore otherwise. Operates on the CURRENT worktree (may be the
# standing dev-burner one, or any other), not MAPLE_MAIN_ROOT, since
# .gitignore is branch-tracked content.
maple_ensure_gitignored() {
  local entry="$1" wt gi pattern commit_msg
  wt="$(git rev-parse --show-toplevel 2>/dev/null)" || return 0
  gi="$wt/.gitignore"

  # m7: match the entry with or without a trailing `/` as a WHOLE LINE,
  # tolerant of a CRLF-terminated .gitignore (a Windows checkout with no
  # `*.gitignore text eol=lf` pin) — a plain `grep -qxF "$entry/"` treats the
  # trailing `\r` as part of the line content and never matches a CRLF file,
  # so every single cycle re-appended a duplicate entry. The trailing `/?`
  # also means a project that already wrote the bare (no-slash) form
  # (matches the dir either way in a .gitignore) isn't treated as missing
  # just because it lacks the slash.
  pattern="^$(printf '%s' "${entry%/}" | sed 's/[.[\*^$()+?{|]/\\&/g')/?\r?\$"
  if [ -f "$gi" ] && grep -Eq "$pattern" "$gi" 2>/dev/null; then
    return 0
  fi

  # B3: a .gitignore whose last line has no trailing newline would otherwise
  # get our append glued onto it — e.g. `node_modules` (no final \n) becomes
  # `node_modules.loop-state/`, which un-ignores `node_modules` AND fails to
  # ignore the new entry. Reproduced with a real credential file: an
  # unterminated `.env.local` line as the last line of .gitignore became
  # `.env.local.loop-state/`, un-ignoring `.env.local` — a subsequent loop
  # `git add -A` would then stage it. Ensure the file ends in a newline
  # first. (Command substitution strips ALL trailing newlines from its
  # output, so `$(tail -c1 "$gi")` is empty exactly when the file already
  # ends in one — this correctly no-ops on an already well-formed file.)
  if [ -f "$gi" ] && [ -s "$gi" ] && [ -n "$(tail -c1 "$gi" 2>/dev/null)" ]; then
    printf '\n' >> "$gi"
  fi

  printf '%s\n' "$entry" >> "$gi"

  # M1: `--only` commits exactly the CURRENT WORKING-TREE content of the
  # named path, ignoring (and never staging/touching) anything else already
  # in the index — a plain `git add .gitignore && git commit` here would
  # sweep a user's unrelated already-staged work into this chore commit
  # (reproduced with a staged wip.txt landing inside it). On any failure,
  # nothing is left staged either way (m8) — `--only` never modifies the
  # index for other paths, and doesn't require a prior `git add` for this
  # one.
  commit_msg="chore: gitignore $entry"
  if (cd "$wt" && git commit --only .gitignore --quiet -m "$commit_msg"); then
    maple_log "added $entry to .gitignore (committed)"
  else
    maple_warn "added $entry to .gitignore but could not auto-commit it — commit manually"
  fi
}

# Thin wrapper — kept so every existing caller (loop-pack commands + this
# file's own callers) is untouched.
maple_ensure_loop_state_gitignored() {
  maple_ensure_gitignored '.loop-state/'
}

# ── link strip + verify (D012, D069) ─────────────────────────────────────────
# `git worktree remove --force` FOLLOWS NTFS junctions in its recursive delete
# (empties the target, leaves the dir) - it gutted the main checkout's
# node_modules three times (2026-07-28..30) and nearly again 2026-10-07, when
# the plugin cache updated mid-reap, the lib's captured script path vanished,
# and the strip silently did nothing. So the strip is FAIL-CLOSED: the tools
# (strip-links.mjs / verify-no-links.mjs, lstat-only node, no PowerShell) are
# resolved when maple_remove_worktree RUNS, not when this file was sourced;
# if they can't be found, can't run, or a link survives, nothing is deleted.

# Write a pid marker under this plugin version's .in_use/ so sync-plugin-cache
# never deletes the version dir a live script is sourced from (D069). Source
# time is the only moment the path is certain to exist.
_maple_mark_in_use() {
  local root pid="$$"
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || return 0
  [ -f "$root/.claude-plugin/plugin.json" ] || return 0
  case "$root" in */plugins/cache/*) ;; *) return 0 ;; esac   # only installed copies; never dirty a repo checkout
  [ -r "/proc/$$/winpid" ] && pid="$(cat "/proc/$$/winpid" 2>/dev/null || echo "$$")"
  mkdir -p "$root/.in_use" 2>/dev/null && : > "$root/.in_use/$pid" 2>/dev/null || true
}
_maple_mark_in_use 2>/dev/null || true

# This lib's own dir, ABSOLUTE, captured once at source time. ${BASH_SOURCE[0]} is
# relative when a script is started as `bash plugin/scripts/agent-wt/x.sh`, so it
# stops resolving as soon as the caller cds elsewhere (maple-land cds to the main
# root before cleanup) - the tools then looked "missing" and every landing kept its
# worktree. Existence is still checked on every call, so a cache version deleted
# mid-run falls through to the other candidates (D069).
_MAPLE_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)" || _MAPLE_LIB_DIR=""

# Print the dir holding strip-links.mjs + verify-no-links.mjs, or nothing.
# Order: this lib's own dir (if it still exists), $CLAUDE_PLUGIN_ROOT, the repo's
# own plugin/ (running from the maple-standard repo), then the NEWEST installed
# cache version. Evaluated on every call.
_maple_resolve_link_tools() {
  local c v
  local cands=()
  [ -n "$_MAPLE_LIB_DIR" ] && cands+=("$_MAPLE_LIB_DIR")
  [ -n "${CLAUDE_PLUGIN_ROOT:-}" ] && cands+=("$CLAUDE_PLUGIN_ROOT/scripts/agent-wt")
  cands+=("${MAPLE_MAIN_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || true)}/plugin/scripts/agent-wt")
  for c in "${cands[@]}"; do
    if [ -f "$c/strip-links.mjs" ] && [ -f "$c/verify-no-links.mjs" ] && [ -f "$c/link-walk.mjs" ]; then
      printf '%s' "$c"; return 0
    fi
  done
  for v in $(ls -d "${HOME:-/nonexistent}"/.claude/plugins/cache/*/maple-standard/*/ 2>/dev/null | sort -V -r); do
    c="${v%/}/scripts/agent-wt"
    if [ -f "$c/strip-links.mjs" ] && [ -f "$c/verify-no-links.mjs" ] && [ -f "$c/link-walk.mjs" ]; then
      printf '%s' "$c"; return 0
    fi
  done
  return 1
}

_maple_err() { printf '[31m[maple] â %s[0m
' "$*" >&2; }

# Strip every link inside a worktree, then PROVE none remain. Returns non-zero
# (loudly) on any failure; the caller must then delete nothing.
maple_strip_reparse_points() {
  local wt="$1" dir tool_wt strip_wt
  [ -e "$wt" ] || return 0
  command -v node >/dev/null 2>&1 || { _maple_err "node not found - cannot strip links, NOT removing $wt"; return 1; }
  dir="$(_maple_resolve_link_tools)" || { _maple_err "link-strip tools not found (plugin updated or moved mid-run?) - NOT removing $wt"; return 1; }
  strip_wt="$wt"; tool_wt="$dir"
  if $MAPLE_IS_WINDOWS; then strip_wt="$(cygpath -w "$wt")"; tool_wt="$(cygpath -w "$dir")"; fi
  node "$tool_wt/strip-links.mjs" "$strip_wt" >&2 || { _maple_err "link strip failed in $wt - NOT removing it"; return 1; }
  maple_verify_no_links "$wt"
}

# Independent re-scan (separate script from the strip). Non-zero = links remain / unscannable.
maple_verify_no_links() {
  local wt="$1" dir v_wt tool_wt
  [ -e "$wt" ] || return 0
  command -v node >/dev/null 2>&1 || { _maple_err "node not found - cannot verify $wt is link-free"; return 1; }
  dir="$(_maple_resolve_link_tools)" || { _maple_err "link-verify tool not found - NOT removing $wt"; return 1; }
  v_wt="$wt"; tool_wt="$dir"
  if $MAPLE_IS_WINDOWS; then v_wt="$(cygpath -w "$wt")"; tool_wt="$(cygpath -w "$dir")"; fi
  node "$tool_wt/verify-no-links.mjs" "$v_wt" >&2 || { _maple_err "links remain in (or could not scan) $wt - NOT removing it"; return 1; }
}

# Safely remove a worktree dir. FAIL-CLOSED (D069): returns non-zero without
# deleting anything if the strip or the post-strip scan fails. Callers must
# treat non-zero as "kept". Order: unlink node_modules junctions, strip all
# links, verify clean, git remove; rm fallback only after a fresh clean scan.
maple_remove_worktree() {
  local wt="$1"
  if [ ! -e "$wt" ]; then git worktree prune; return 0; fi
  maple_unlink_node_modules "$wt"
  maple_strip_reparse_points "$wt" || return 1
  if git worktree remove --force "$wt" 2>/dev/null; then return 0; fi
  maple_verify_no_links "$wt" || return 1
  rm -rf "$wt" 2>/dev/null     || { $MAPLE_IS_WINDOWS && cmd //c rmdir //s //q "$(cygpath -w "$wt")" >/dev/null 2>&1; } || true
  git worktree prune
  # Windows cannot delete a directory that is some process's cwd (typically the shell that
  # started maple-land from inside the worktree). If everything inside is gone and git no longer
  # tracks it, an EMPTY dir is all that is left - it holds no data and no links, so the removal
  # succeeded; say so instead of reporting KEPT. maple-reap clears empty leftovers later.
  if [ -e "$wt" ] && [ -d "$wt" ] && [ -z "$(ls -A "$wt" 2>/dev/null)" ]; then
    maple_warn "removed $wt; an empty directory is left because a shell is cd'd inside it - maple-reap clears it later"
    return 0
  fi
  [ ! -e "$wt" ] || { _maple_err "could not fully remove $wt"; return 1; }
}

# ── cross-platform port kill ─────────────────────────────────────────────────
maple_kill_port() {
  local port="$1" pid=""
  if command -v lsof >/dev/null 2>&1; then
    pid="$(lsof -ti "tcp:${port}" 2>/dev/null | head -1 || true)"
  elif command -v ss >/dev/null 2>&1; then
    pid="$(ss -tlnp "sport = :${port}" 2>/dev/null | awk '/LISTEN/{match($0,/pid=([0-9]+)/,a); print a[1]}' | head -1 || true)"
  elif command -v powershell.exe >/dev/null 2>&1; then
    pid="$(powershell.exe -NoProfile -NonInteractive -Command \
      "(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess" 2>/dev/null | tr -d '\r' || true)"
  fi
  [ -n "$pid" ] || return 0
  maple_log "freeing port ${port} (pid ${pid})"
  kill "$pid" 2>/dev/null \
    || powershell.exe -NoProfile -NonInteractive -Command "Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue" 2>/dev/null \
    || true
}

# ── the global lock ──────────────────────────────────────────────────────────
# `mkdir` is atomic on every platform -> the canonical no-deps mutex. The
# winner writes a meta file (pid + epoch + slug) so others can detect a stale
# holder.
_maple_now()        { date +%s; }
_maple_lock_meta()  { printf '%s\n%s\n%s\n' "$$" "$(_maple_now)" "${1:-?}" > "$MAPLE_LOCK_DIR/meta"; }
_maple_lock_pid()   { sed -n '1p' "$MAPLE_LOCK_DIR/meta" 2>/dev/null || echo ""; }
_maple_lock_epoch() { sed -n '2p' "$MAPLE_LOCK_DIR/meta" 2>/dev/null || echo 0; }
_maple_lock_slug()  { sed -n '3p' "$MAPLE_LOCK_DIR/meta" 2>/dev/null || echo "?"; }

_maple_pid_alive() { kill -0 "$1" 2>/dev/null; }

# mtime of a dir, epoch seconds. GNU stat (Linux, git-bash/MSYS), then BSD
# stat (macOS); if neither exists, fail open to "just now" (age 0) rather
# than mis-declaring a lock stale because `stat` itself is missing.
_maple_dir_mtime() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || _maple_now
}

# A lock is stale ONLY when its holder is dead (D066). It used to also be stolen
# from a LIVE holder once older than a TTL (default 900 s) while real gates run
# 11-95 minutes - two sessions then believed they held the lock. Age never
# frees a lock whose pid is alive.
#
# MJ-2: `mkdir` (the atomic acquire) and `_maple_lock_meta` (the pid/epoch
# write) are two separate steps, so a competitor can observe the lock dir WITH
# NO meta yet. A missing/unparseable pid is therefore NOT stale at once: only a
# lock dir whose own mtime is older than MAPLE_LOCK_GRACE (default 120 s) with
# no usable pid (a holder that died between mkdir and the write) is reclaimed.
#
# m4: clock skew can put a dir's mtime in the FUTURE - the age is clamped to >= 0.
#
# m6: a corrupted meta file (pid not a plain integer) is treated like a missing
# one - fail SAFE toward "not stale" until the grace period passes, never toward
# stealing from whoever might still hold it.
_maple_clamp_age() { local a="$1"; [ "$a" -lt 0 ] && a=0; printf '%s' "$a"; }

_maple_lock_is_stale() {
  local pid age
  pid="$(_maple_lock_pid)"
  case "$pid" in
    ''|*[!0-9]*) pid="" ;;
  esac
  if [ -n "$pid" ]; then
    if _maple_pid_alive "$pid"; then return 1; fi   # live holder: never stale, however old
    return 0                                         # dead holder: stale at once
  fi
  age="$(_maple_clamp_age $(( $(_maple_now) - $(_maple_dir_mtime "$MAPLE_LOCK_DIR") )))"
  [ "$age" -ge "$MAPLE_LOCK_GRACE" ]
}

maple_lock_acquire() {
  local slug="${1:-?}" waited=0 next_progress=0
  while true; do
    if mkdir "$MAPLE_LOCK_DIR" 2>/dev/null; then
      _maple_lock_meta "$slug"
      maple_ok "acquired land lock (slug=$slug)"
      return 0
    fi
    if _maple_lock_is_stale; then
      maple_warn "stealing stale land lock (holder pid=$(_maple_lock_pid) slug=$(_maple_lock_slug))"
      rm -rf "$MAPLE_LOCK_DIR" 2>/dev/null || true
      continue
    fi
    [ "$waited" -lt "$MAPLE_LOCK_WAIT" ] \
      || maple_die "timed out after ${MAPLE_LOCK_WAIT}s waiting for the land lock (held by slug=$(_maple_lock_slug) pid=$(_maple_lock_pid))."
    # Progress line at the start, then roughly every 30s — a silent multi-
    # minute wait looks identical to a hang from the caller's side (and a
    # Claude Code Bash call has its own timeout that can fire first).
    if [ "$waited" -ge "$next_progress" ]; then
      maple_log "land lock held by slug=$(_maple_lock_slug) — queueing (waited ${waited}s/${MAPLE_LOCK_WAIT}s, polls every ${MAPLE_LOCK_POLL}s)…"
      next_progress=$(( waited + 30 ))
    fi
    maple_sleep "$MAPLE_LOCK_POLL"
    waited=$(( waited + MAPLE_LOCK_POLL ))
  done
}

# Release only if WE hold it (don't clobber a holder that stole after a TTL).
maple_lock_release() {
  if [ -d "$MAPLE_LOCK_DIR" ] && [ "$(_maple_lock_pid)" = "$$" ]; then
    rm -rf "$MAPLE_LOCK_DIR" 2>/dev/null || true
    maple_log "released land lock"
  fi
}
