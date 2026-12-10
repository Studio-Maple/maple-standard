---
type: guide
title: Ledger flow rule (planned date, owner session, waits-on trigger)
description: every open task carries a planned date, the owner session that is responsible for it (by:) and, when it waits, a machine-readable trigger (depends or waits); open tasks may not vanish in bulk; where the rule is enforced (task.mjs, the PreToolUse ledger guard, the intent-repo pre-commit hook) and what it cannot catch.
tags: [ledger, tasks, hooks, enforcement]
timestamp: 2026-12-10
audience: agents and the owner writing or backfilling tasks.md
authoritative_for: [the ledger flow rule syntax, the validator, its three enforcement points, the bulk-loss rule for open tasks]
code: [plugin/scripts/docs/check-ledger.mjs, plugin/scripts/docs/task.mjs, plugin/scripts/docs/install-ledger-hook.mjs, plugin/scripts/docs/ledger-hook-run.mjs, plugin/hooks/ledger-hook-refresh.mjs, plugin/scripts/docs/next-task-id.mjs, plugin/hooks/guards/ledger-guard.mjs, plugin/scripts/docs/lib/intent.mjs, plugin/scripts/docs/check-ledger.test.mjs, plugin/scripts/docs/check-ledger-owner-wait.test.mjs, plugin/scripts/docs/lib/task-blocks.mjs, plugin/scripts/docs/lib/close-evidence.mjs, plugin/scripts/docs/close-evidence.test.mjs]
---
# Ledger flow rule

Owner rule ([[decisions]] D096, #T944): no unscheduled tasks, and no task that waits silently. Owner rule D098: no task without an owner session. Enforced at write time.

## Rule

Every open task (not `done`/`cancelled`, box unchecked) has `planned: YYYY-MM-DD`; an estimate is fine. A task that
waits (`status: blocked`) says what it waits on, machine-readably:

| field | meaning | trigger |
|---|---|---|
| `depends: #T921` (or `#T921, #T922`) | waits on tasks | those tasks close |
| `waits: owner — <what>` | waits on the owner | owner acts |
| `waits: session <name> — <what>` | waits on a session | that session answers |
| `waits: session "<title with spaces>" — <what>` | same, by desktop title | that session answers |
| `waits: event <YYYY-MM-DD or description> — <what>` | waits on an event | the date / the event |

`blocks:` stays the human description and no longer satisfies the rule alone. An `open` task with a future `planned`
is queued (the date is the trigger). An `open` task with a past `planned` and no `depends`/`waits` is **overdue**: the
validator warns, never refuses. `done`/`cancelled` need nothing.

Also settable through `task.mjs`: `due`, `parent`, `phases`, `phase` (and `planned`, `depends`, `waits`).

A session `<name>` after `waits: session` is one token (an id or handle such as `local_…`, `pm-app`) or a double-quoted title
with spaces; an unclosed quote, an empty title or text after the closing quote before the dash is malformed.

## Owner-wait detail (`why:`, `ask:`)

A task that waits on the owner can carry the question's context and its answer options, which the desk mirror shows in the owner queue:

```
  waits: owner — Deploy 1.4.2 to production?
  why: Smoke tests passed; fixes the dialer crash.
  ask:
    - Deploy now — ships tonight (recommended)
    - Not yet — wait for Monday
```

- `why:` one line, at most 600 chars. Settable through `task.mjs set <ID> why=...`.
- `ask:` has 2-4 option lines, `- <label> — <detail>`, at the same indent as `ask:` or deeper (both count). An `ask:` with no options is an error ("`ask:` has no options; list 2–4 `- <label> — <detail>` lines under it"). Label 1-60 chars, unique ignoring case; detail at most 300 chars (it may contain colons); at most one option ends with `(recommended)`. The parser reads them into `fields.ask` (a list of `{label, detail, recommended}`), so an option never becomes a field. `task.mjs set` / `done` keep the option lines verbatim in either layout; a new field lands after the whole block. Write it with `task.mjs set <ID> --ask "<question>" --option "<label> — <detail>" --option "..."` (2-4 `--option`; the first becomes `(recommended)`; sets `waits: owner — <question>`; a second call replaces the block). `(recommended)` right after the label also counts.
- Violations are added-only like every other rule. `why:` or `ask:` without `waits: owner — ...` is a warning, not an error (they only reach the owner queue with that trigger).
- **Owner-wait quality (#T22), warnings only.** A task with `waits: owner — ...` should carry `why:` and either an `ask:` with 2+ options (recommended first) or a `steps:` list (`task.mjs set <ID> --step "<what the owner must do>" [--step ...]`; also `steps: <one line>`). A task that is done/cancelled/archived or checked but still has `waits: owner` warns to drop the wait. Each warning names the fix command (`task.mjs set <ID> why=...`, `set <ID> --ask ... --option ...`). Never an error.
- A task line must be `- [ ] **#T5 — Title.** body`; a bare `- [ ] #T5 Title` is not a task and `task.mjs` reports "not found".

## Owner session (`by:`, D098)

Every open task (any status except `done`/`cancelled`) carries `by: <session name>`: the non-empty name of the session
responsible for it. A session, not a person: `by: owner`, `by: me` (and `myself`, `user`, `human`, `none`, `tbd`, ...) are
refused. The value runs to the end of the field, so multi-word names need no quotes (`by: Acme Platform Lead`).

- `task.mjs add ... --by "<session>"` (or `by=<session>`). Without it the default is the app's PM session: the
  `.maplelens/desk.json` `pmSession` (a name, or a session id that resolves to the desk's session title when it knows it,
  else the id as configured), else `maple.config.json` `maplework.pmSession`, else `add` refuses before allocating an ID.
- `task.mjs set <ID> by=` is refused on an open task (even a legacy one): name the owner session instead.
- Same added-only enforcement as D096 (`check-ledger.mjs`, `ledger-guard`, pre-commit hook): an old by-less task never
  blocks an unrelated edit while ledgers backfill; a new open task without `by:`, or an edit that makes it `owner`/`me`, is refused.

## Closing a task needs evidence (`landed:`)

A task closes as `done` only with proof that the work reached the target branch, or an honest note that there was no code change:

- `landed: <sha>` on the task, where the sha is an ancestor of the project's target branch. The target is resolved like the land scripts do: `maple.config.json` `repo.devBranch`, else `repo.prodBranch`, else the remote's default branch, else `main`. The check runs in the CODE repo (the `--root` / cwd project, never the intent repo), with `git merge-base --is-ancestor` against `<remote>/<branch>` as it is (no fetch), then against the local branch. If git cannot answer (unknown sha, no such branch, not a git repo) the close is refused rather than guessed.
- OR `evidence: none` together with a `why:` line, for work with no code change (a decision, research, an owner action).

```
node plugin/scripts/docs/task.mjs done T5 --landed <sha>                       # sets landed: <sha>, checks it, closes
node plugin/scripts/docs/task.mjs done T5 --no-evidence --why "<reason>"       # sets evidence: none + why:, closes
node plugin/scripts/docs/task.mjs set T5 status=done landed=<sha>              # same rule on the set path
```

- A refusal names the missing field and prints those commands. `maple-land.sh` writes `landed: <date> <short sha>` (the landed tip) on the task when its branch was started with `--task`, so a later plain `done T5` passes; land never closes the task.
- `--app <tenant>` from another repo: when no code repo is resolvable, `done --landed <sha>` records the sha as given and prints one line saying ancestry was not checked. A sha that only sits in the field is refused in that case.
- Only NEW closes are checked. A task already `done` (or a checked box) is never re-validated, and `check-ledger` does not error on old closed entries. `cancelled` needs no evidence.
- `ledger-guard` has the text-level half: an Edit/Write that flips an open task to done (status or box) without `landed:` carrying a sha, or `evidence: none` + `why:`, on that task is denied with the same message. It does not run git.

## No bulk loss of open tasks

One change to a `tasks.md` may not make open tasks disappear in bulk. Enforced in code at the same three points as the rules above, with one shared function (`bulkLoss` in `check-ledger.mjs`).

- **Lost open task**: an id that is open in the old version (`- [ ] **#T###`, status not `done`/`cancelled`/`archived`) and is absent from the new version, in any state. A task that is still there as closed `[x]` or cancelled is not lost.
- **More than 3 lost open tasks in one file: refused.** The message gives the count, the first 20 ids and the fix: restore them, or close or cancel each one with `task.mjs` (`done <ID> --landed <sha>`, `done <ID> --no-evidence --why "<reason>"`, `set <ID> status=cancelled`).
- **1 to 3 lost open tasks: allowed, with a warning line** naming the ids.
- **Wholesale rewrite: refused.** The new version drops more than half of all task entries, at least 20, and at least one of the dropped entries was open.
- **Never a loss:** closing or cancelling tasks (any number); removing closed and cancelled entries (the sweep, any size); moving entries, changing headings, retitling; adding tasks.
- **Not checked:** a brand-new file, a file whose old version has fewer than 4 tasks.
- **Deleted and renamed files (pre-commit).** A deleted `tasks.md` is compared as "new version = empty", so every open task in it is lost. A renamed one (git rename detection, old or new name `tasks.md`) is compared with its old path's HEAD content: a pure rename passes, a rename that also drops tasks does not. A rename that changes most of the file is seen by git as a delete plus a new file, and the delete is refused. Copies are not paired (a copy is a new file).
- **No override flag.** A real bulk cleanup is done by closing or cancelling the tasks, which is recorded, and sweeping the closed entries in a later change. `check-ledger.mjs --warn` and `hooks.ledgerGuard: warn` do not relax it (`hooks.ledgerGuard: off` turns the whole guard off).

| point | old version | new version |
|---|---|---|
| pre-commit (`check-ledger.mjs --staged`) | `HEAD:<path>` | the staged file |
| `ledger-guard` (Write / Edit / MultiEdit) | the file on disk | the content the call would produce |
| `task.mjs` (every write of `set` / `done` / `title`; `add` through `allocateAndInsert` in `next-task-id.mjs`) | the file on disk | the text it is about to write |

`task.mjs` never removes an entry, so its check only fires on a bug.

### How an installed hook stays current

The pre-commit hook keeps a copy of `check-ledger.mjs` in `<git common dir>/maple-hooks/`. Two mechanisms stop it from staying on an old rule set after a plugin update:

1. **The stub runs the newest checker it can find.** It calls `maple-hooks/ledger-hook-run.mjs` (a small launcher the installer copies), which picks, in order: the newest installed plugin copy listed in `<config dir>/plugins/installed_plugins.json` (`CLAUDE_CONFIG_DIR`, else `~/.claude`) when its version is newer than the one recorded at install time; else the plugin copy recorded at install time (`maple-hooks/ledger-plugin.json`: plugin root and version); else an installed copy of the same version; else the embedded copy. A plugin copy older than the recorded version is never used. A chosen copy that does not parse falls back to the embedded one with one stderr line. `MAPLE_LEDGER_HOOK_TRACE=1` prints which copy ran.
2. **SessionStart refreshes a stale install.** `plugin/hooks/ledger-hook-refresh.mjs` (registered on SessionStart, 3 second budget, fails open with one stderr line) looks at the session's repo and the project's intent repo. Where the ledger stub is installed and `core.hooksPath` points at it, a stub or copy that differs from this plugin's is rewritten. It never installs a hook where there is none, never takes over a `core.hooksPath` elsewhere, and leaves copies written by a newer plugin alone. It is skipped in desk runs (`MAPLE_DESK_RUN=1`).

A stub from before this (it runs the embedded copy directly) keeps working unchanged; the SessionStart refresh replaces it and its copy the first time a session starts in that repo or in a project that names it as its intent repo. An intent repo that no session ever starts in or points at still needs `node plugin/scripts/docs/install-ledger-hook.mjs <repo>` once.

## Use

```
node plugin/scripts/docs/task.mjs add "Title" --planned 2026-12-10 --by "pm-myapp"   # planned=DATE also works; --by defaults to the PM session
node plugin/scripts/docs/task.mjs set 42 status=blocked depends=#T41
node plugin/scripts/docs/task.mjs set 42 status=blocked waits="owner — approve the cost"
node plugin/scripts/docs/task.mjs set 42 why="Smoke tests passed" --ask "Deploy 1.4.2?" --option "Deploy now — ships tonight" --option "Not yet — wait for Monday"
node plugin/scripts/docs/check-ledger.mjs docs/tasks.md [--warn] [--json]   # `#T### — what is missing`
```

## Enforcement points

1. **`task.mjs`**: `done` / `set status=done` need close evidence (above); `add` without a planned date is refused before an ID is allocated; `set` is refused when the task gains
   a violation it did not have (so `status=blocked` needs depends/waits, and removing the only trigger is refused). The
   error names what to add, with an example.
2. **PreToolUse `ledger-guard`** (plugin hook, D065): Write/Edit/MultiEdit on the file named by `maple.config.json`
   `docs.tasks` (or the desk's `<intentRepo>[/<intentFolder>]/tasks.md`) is validated on the RESULTING content and denied when it adds a
   violation; violations already in the file never block an unrelated edit (backfill period). A shell redirect, `tee`,
   `sed -i` or `Set-/Add-Content` into the ledger is refused outright (it cannot be validated before it runs); use
   `task.mjs` or the Edit tool. `maple.config.json` `hooks.ledgerGuard`: `off | warn | deny` (default `deny`).
3. **Intent-repo pre-commit**: `node plugin/scripts/docs/install-ledger-hook.mjs <repo> [...]` installs a fail-closed
   hook (absolute `core.hooksPath` in the git common dir, like `prepush/install-hooks.mjs`) with its own copy of the
   checker. Every staged `tasks.md` at any depth (one folder per app in MapleIntent) is compared with its HEAD version and
   the commit is refused when it adds a violation or loses open tasks in bulk. `--check` verifies it; re-run to heal a reset `core.hooksPath`
   or a checker copy that a plugin update left out of date.
   Flags are parsed strictly: `--help`/`-h` prints usage and writes nothing; an unknown flag or a non-directory argument exits 2
   and writes nothing. The installer never overwrites a foreign hook: a `maple-hooks/pre-commit` without its marker line (for
   example the fail-closed stub from `install-hooks.mjs`) is moved to `pre-commit.prev` and run first by the ledger stub (its
   failure blocks the commit; if it goes missing the commit is refused). `--force` over a `core.hooksPath` elsewhere chains that
   directory's `pre-commit` in place (its other hooks are not carried over). Re-running is idempotent and never chains twice.
   Both installers write `maple-hooks/pre-commit`, so re-run this one after `install-hooks.mjs`.

## Not covered

- Writes that bypass the plugin (editor outside Claude Code, `node -e`, a script that writes the file) are caught only
  by the pre-commit hook, and only in repos where it is installed.
- The `depends` target is not checked for existence (closed tasks are swept from the ledger).
- **Desk config, `intentFolder`.** `.maplelens/desk.json` names `intentRepo` (the intent repo, relative to the project or absolute) and, when one repo holds every app with a folder per app, an optional `intentFolder`. The intent ledgers (`tasks.md`, `decisions.md`, `gaps.md`, `goals.md`, `log.md`) then live in `<intentRepo>/<intentFolder>/`; without it they sit at the repo's top level (unchanged). One helper, `plugin/scripts/docs/lib/intent.mjs`, resolves them for everything (`resolveDocsConfig` calls it, so `task.mjs` incl. `--app`, both `next-task-id.mjs` entry points, `ledger-guard`, the drift gate and doc-search follow). Order: (1) `desk.json` `intentRepo` + `intentFolder`; (2) else `maple.config.json` `docs.intentRepo` (absolute, or relative to the project root) + `docs.intentFolder`, each file named by the basename of its configured `docs.<key>` or the default; (3) else the `docs.*` paths and defaults (unchanged). That makes it work for apps that run no desk. `--app` only finds the project root from the desks registry, then the same order applies. The pre-commit hook needs no config (any staged `tasks.md` at any depth), and `write-scope-guard` allows direct writes to the intent location: a desk-declared `intentRepo` whole (unchanged), a config-declared one narrowly (`<intentRepo>/<intentFolder>/` when `intentFolder` is set, else the whole `intentRepo`; resolved with the shared helper, `..` and symlink escapes still blocked). Writes there still pass through `ledger-guard` (D096). `hooks.writeAllow` stays the manual exception list.
- `task.mjs` and `check-ledger.mjs` parse flags strictly (#T17): `--help`/`-h` prints usage (exit 0); an unknown flag prints usage on stderr (exit 2); nothing is read as a path or written in either case.
- The desk's own write-through commits go through git, so the pre-commit hook applies to them.
