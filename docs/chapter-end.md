---
type: guide
title: Chapter-end (context trigger, PreCompact checkpoint, /session-end chapter)
description: how a long session survives compaction - the 370K-token trigger hook, the always-on PreCompact checkpoint file, and /session-end chapter mode, with how context size is measured and where it is inaccurate.
tags: [hooks, commands, session, compaction]
timestamp: 2026-12-07
audience: the owner and anyone debugging why a session was or was not told to log a chapter
authoritative_for: [the chapter trigger hook, the PreCompact checkpoint, /session-end chapter mode, context-size measurement]
code: [plugin/hooks/chapter-trigger.mjs, plugin/hooks/guards/chapter-guard.mjs, plugin/hooks/guard.mjs, plugin/hooks/precompact-checkpoint.mjs, plugin/hooks/hooks.json, plugin/scripts/chapter/lib.mjs, plugin/scripts/chapter/checkpoint.mjs, plugin/scripts/chapter/fetch-missions.mjs, plugin/commands/session-end.md, plugin/scripts/hooks/chapter.test.mjs]
---
# Chapter-end

> Owner-approved 2026-12-07 ([[decisions]] D092). On by default, no config key; fail-open everywhere.

A long session loses its working memory at auto-compaction. Chapter-end gives it a seam: a **chapter** is a logged
checkpoint with a resume note, taken before the context is summarized away. The session keeps running.

## The three parts

1. **Trigger.** The per-tool-call half is a guard, `plugin/hooks/guards/chapter-guard.mjs`, run at the end of every
   plan by the ONE PreToolUse dispatcher `guard.mjs` (D065: no process of its own per tool call; it never denies, its
   message rides the dispatcher's `additionalContext`). `plugin/hooks/chapter-trigger.mjs` (same logic) is registered
   only on UserPromptSubmit and SessionStart (per prompt / per session, never per tool call). When the measured
   context first reaches **370,000 tokens** it injects "Run /session-end now (chapter)...". Once per crossing:
   per-session state in the OS temp dir (`maple-chapter/<session>.json`, `fired`; no git lookup on the hot path). It
   re-arms when the figure falls back under the threshold, when a compaction boundary appears in the transcript, on
   SessionStart with source `compact` or `clear`, and when the PreCompact hook runs. A subagent's tool call
   (`agent_id` in the input) is ignored. After a compaction (SessionStart source `compact`) it also points the model
   at the checkpoint file.
   - `MAPLE_CHAPTER_THRESHOLD=<tokens>` overrides the 370000 default (positive integer; junk is ignored). The default
     stays 370000 as the owner asked, but see the compaction note under the limits below.
   - `MAPLE_CHAPTER_DISABLE=1` turns the trigger off (the PreCompact checkpoint stays on).
2. **Checkpoint (`plugin/hooks/precompact-checkpoint.mjs`)** on PreCompact, auto or manual, even when the model skipped
   `/session-end`. Writes `<main checkout>/.maple/checkpoints/<session>.md` (the plugin's gitignored `.maple/` state dir,
   shared by every worktree; never `docs/` and never `~/.claude/projects/*/memory/`): branch, commits since the session's
   first transcript timestamp (cap 20; the last 10 when there are none or the start is unknown), uncommitted files (cap
   40), open missions, and the in-progress item of the last `TodoWrite` call (or "not determinable").
   Open missions come from the desk named in `.maplelens/desk.json` (top of the worktree or the main checkout): a GET of
   `<api>/v1/missions?status=proposed,queued,running,blocked,review`, **loopback API only**, the token injected by the
   sanctioned `maple-secret run` wrapper (the hook never reads the store), 2.5 s budget. **Least privilege: only a
   read-scope credential is used**, the one named by `localReadCredential` in `desk.json`. The write credential
   (`localWriteCredential`) is never touched. No desk file, no `localReadCredential`, a down desk or a bad answer: the
   "Open missions" section is dropped from the checkpoint (the reason goes to the events log) and nothing else changes. Events (`checkpoint`, `error`, `fired`, `rearmed`, `reset-*`) go to `.maple/chapter-events.jsonl`.
   **Never blocks compaction:** every error is caught, logged, exit code 0, nothing printed. Hook timeout 20 s.
3. **`/session-end chapter`** (`plugin/commands/session-end.md`). Chapter mode (argument `chapter`, or the hook text)
   appends a log entry titled `Chapter: ...` (next global `S###`, body ends with "In flight: ... Next: ...") and a
   `## Resume note (chapter)` section to the checkpoint file, runs the docs gate and continues. It does not close the
   session, end missions, mark tasks done or run the reflection step. Without `chapter` the command is unchanged.

## How context size is measured, and its limits

The hook input has `transcript_path` but no token count. The figure is the **last main-chain assistant message's
`usage`** in the transcript tail (last 1 MB): `input_tokens + cache_creation_input_tokens + cache_read_input_tokens +
output_tokens`, i.e. what the next request starts from. Sidechain (subagent), synthetic and API-error messages are
skipped; a `compact_boundary` row makes the figure unknown until the next assistant reply. Transcripts under 300 KB are
not parsed (too small to hold 370K tokens).

Checked against real sessions: for about 25 compactions across three local sessions the estimate matched the recorded
`compactMetadata.preTokens` within 1% (worst case 0.98%, always an under-estimate).

Limits:
- **Lags by one turn.** Text added after the last assistant message (a large tool result, the prompt) is not counted
  until the next reply. A single huge tool result can push past the threshold unseen.
- **Auto-compact does not fire at a fixed 400K.** In the sampled transcripts it fired at about 367K (below the 370K
  default), and at other sizes on other sessions, so the trigger can arrive after the compaction it was meant to
  precede. The PreCompact checkpoint is the guarantee; the trigger is best effort. Set `MAPLE_CHAPTER_THRESHOLD`
  (for example 330000) if that happens; the default is deliberately unchanged.
- A usage block larger than the 1 MB tail window, or a transcript format change, yields "no figure": the hook stays
  silent (fail open) rather than guessing.
- Cost: in-process inside the dispatcher: one stat per tool call, a 1 MB tail read and parse only past 300 KB of
  transcript (about 7 ms measured), a small state file read. No extra process, no git.
