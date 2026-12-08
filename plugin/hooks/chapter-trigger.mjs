#!/usr/bin/env node
// UserPromptSubmit + SessionStart hook - "chapter trigger" (docs/chapter-end.md, D092). Its per-tool-call half is
// guards/chapter-guard.mjs inside the PreToolUse dispatcher (D065: no process of its own per tool call). Watches the
// session's context size (the last main-chain assistant usage in the transcript) and, ONCE per crossing of 380K tokens
// (auto-compact fires at 400K), injects additionalContext telling the model to run /session-end now (chapter).
// State is per session in the OS temp dir (maple-chapter/<session>.json). It re-arms when the figure drops below the threshold,
// when a compaction boundary appears in the transcript, on SessionStart source compact|clear, and from the
// PreCompact checkpoint hook. A subagent's tool call (agent_id present) never counts. On SessionStart after a
// compaction it also points the model at the checkpoint file. Env: MAPLE_CHAPTER_THRESHOLD, MAPLE_CHAPTER_DISABLE=1.
// Fail OPEN: any error -> stderr, exit 0, no output.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLine, mainRoot } from "../scripts/reminders/store.mjs";
import {
  AUTO_COMPACT_AT, checkpointPath, defaultStateDir, EVENTS, measureTranscript, readState, resetState, thresholdTokens, TRIGGER_TEXT, triggerDisabled, writeState,
} from "../scripts/chapter/lib.mjs";

const k = (n) => `${Math.round(n / 1000)}K`;

export function message(tokens) {
  return `Context is at about ${k(tokens)} tokens; auto-compact fires at ${k(AUTO_COMPACT_AT)}. ${TRIGGER_TEXT}: invoke the session-end skill with the argument "chapter" to log this chapter and write the resume note (what is in flight, the next step). It does not end the session, end missions or close tasks. Then continue the work.`;
}

/**
 * Returns { out } with the hook JSON to print (or null). `deps`: vars (the environment), stateDir, root (the main
 * checkout, resolved lazily with git ONLY when an event is logged or a checkpoint is looked up: the per-tool-call path
 * (guards/chapter-guard.mjs) must never spawn a process).
 */
export function run(input, deps = {}) {
  const vars = deps.vars ?? process.env;
  if (triggerDisabled(vars)) return { out: null };
  if (input?.agent_id) return { out: null }; // a subagent's tool call says nothing about the main context
  const sid = typeof input?.session_id === "string" && input.session_id ? input.session_id : null;
  if (!sid) return { out: null };
  const dir = deps.stateDir ?? defaultStateDir();
  let root;
  const getRoot = () => (root ??= deps.root ?? mainRoot(input?.cwd || process.cwd()));
  const event = input?.hook_event_name;
  const log = (verdict, tokens = null) => {
    try {
      const r = getRoot();
      if (r) appendLine(resolve(r, EVENTS), { ts: new Date().toISOString(), event, sessionId: sid, verdict, tokens });
    } catch { /* best effort */ }
  };

  if (event === "SessionStart") {
    if (input.source !== "compact" && input.source !== "clear") return { out: null };
    resetState(dir, sid);
    log("reset-" + input.source);
    const r = input.source === "compact" ? getRoot() : "";
    if (!r || !existsSync(checkpointPath(r, sid))) return { out: null };
    const ctx = `Context was just compacted. A deterministic checkpoint (branch, commits, uncommitted files, open missions) is at ${checkpointPath(r, sid)}; the latest chapter resume note is in the project log. Read them before continuing.`;
    return { out: { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ctx } } };
  }

  const { tokens } = measureTranscript(input?.transcript_path);
  const st = readState(dir, sid);
  if (tokens === null) {
    // No figure: right after a compaction boundary (or a small transcript). A fired flag no longer applies.
    if (st.fired) { resetState(dir, sid); log("reset-unknown"); }
    return { out: null };
  }
  if (tokens < thresholdTokens(vars)) {
    if (st.fired) { writeState(dir, sid, { fired: false, firedAt: null, tokens }); log("rearmed", tokens); }
    return { out: null };
  }
  if (st.fired) return { out: null };
  writeState(dir, sid, { fired: true, firedAt: new Date().toISOString(), tokens });
  log("fired", tokens);
  const eventName = event === "UserPromptSubmit" ? "UserPromptSubmit" : "PreToolUse";
  return { out: { hookSpecificOutput: { hookEventName: eventName, additionalContext: message(tokens) } } };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", () => {
    try {
      const { out } = run(JSON.parse(buf));
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    } catch (e) {
      process.stderr.write(`chapter-trigger: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
