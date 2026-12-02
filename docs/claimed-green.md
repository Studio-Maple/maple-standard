---
type: guide
title: claimed-green Stop hook (beta)
description: opt-in beta Stop hook that compares a session's "gate X is green" claims with the gate ledger for the current HEAD: config, detection rules and limits, ledger and event formats, warn vs block.
tags: [hooks, gates, beta]
timestamp: 2026-12-02
audience: anyone enabling it in a project, or reading its events to judge whether it earns a place
authoritative_for: [the claimed-green hook's behavior, config block, ledger and events formats, and known limits]
code: [plugin/hooks/claimed-green.mjs, plugin/hooks/hooks.json, plugin/scripts/hooks/claimed-green.test.mjs]
---
# claimed-green Stop hook (beta)

> **Status:** beta, opt-in. Owner-approved 2026-12-02 ([[decisions]] D088); **review 2026-12-09**. First and only
> consumer: the Caller (EasyCall) project. Related: [[quality]] (hook matrix), [[predeploy-gate]].

A session sometimes tells the owner "ci:local is green" when no passing run of that gate exists for the commit it is
on. This Stop hook checks the claim against the gate's own ledger and warns (or blocks once).

## Enable

Add a block to the project's `maple.config.json`. **No `claimedGreen` key = the hook exits silently (fully inert).**

```json
"claimedGreen": {
  "mode": "warn",
  "gates": ["ci:local", "predeploy"],
  "ledger": ".maple/gate-runs.jsonl",
  "events": ".maple/claimed-green-events.jsonl"
}
```

`mode` is `warn` (default) or `block`; `ledger` and `events` default to the paths above, relative to the git toplevel of
the hook's cwd (so a worktree uses its own `.maple/`; `.maple/` is gitignored by the plugin).

## What it does on each Stop

1. Reads the last assistant text from the hook's `transcript_path` (falls back to `last_assistant_message`).
2. **Claim detection:** a gate name (case-insensitive) with a claim word within 60 characters on either side. Claim
   words: green, pass, passed, passes, passing, exit 0, all checks, ירוק, עבר, עברו (whole words). A claim word
   directly after not / never / no / n't / without / לא (at most one word between) is ignored.
3. **Verdict per claimed gate**, from ledger rows `{gate, head, exit, ts, logPath, cwd}`: take the latest row for
   that gate whose `head` equals `git rev-parse HEAD`. `exit == 0` = `verified`; any other exit = `mismatch`; no such
   row = `no-run`. (Heads match on a prefix of at least 7 characters.)
4. Appends one event per claimed gate to the events file: `{ts, sessionId, gate, claimSnippet (<=120 chars),
   ledgerState ("exit 1 @abc1234" / "no run on HEAD abc1234"), verdict, mode, firedBlock}`.
5. On any mismatch / no-run: **warn** prints `{"systemMessage": ...}` (one line per gate:
   `claimed-green (beta): you claimed <gate> green, but the ledger shows <ledgerState>.`) and exits 0. **block**
   prints `{"decision":"block","reason": ...}` with the same lines plus "Re-run the gate through its recorder or
   correct the claim." If `stop_hook_active` is true it only warns, so a session is never trapped.

## Fail open

Unparseable input, a missing or malformed transcript, config or ledger, no git repo, or any exception: message to
stderr, exit 0, no block. The hook reads only the transcript, `maple.config.json` and the two `.maple/` files, never
`.env*` or credentials.

## Known limits (beta)

- Keyword heuristic, not understanding: "ci:local is green except two tests" matches; "if ci:local passes we ship"
  matches; "ci:local, which did not pass" is caught only when the negation sits right before the claim word.
- Only the first claim per gate per message is recorded. Only gates listed in `gates` are watched.
- Hebrew `עבר` also means "past": a match needs the gate name within 60 characters, but false positives are possible.
- The hook does not write the ledger. Something (a gate recorder) must append rows; with none, every claim is `no-run`.

## Review 2026-12-09

Read the events file: count `no-run` / `mismatch` vs `verified`, and false positives from the snippets. Keep, tune the
word lists, or remove the hook.
