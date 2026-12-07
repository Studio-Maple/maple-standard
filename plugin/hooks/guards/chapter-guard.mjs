// Chapter-end context trigger as a dispatcher guard (D065, D092): runs inside guard.mjs on every tool call, so it adds NO
// process of its own. A guard that never denies: it returns a `warn`, which the dispatcher delivers as additionalContext
// (and on stderr). Cheap by construction: one stat of the transcript, and only past 300 KB a 1 MB tail parse; no git.
// Logic lives in hooks/chapter-trigger.mjs (shared with the UserPromptSubmit/SessionStart registration).
import { run } from "../chapter-trigger.mjs";

export function check(ctx) {
  const p = ctx.payload;
  const { out } = run({ ...p, hook_event_name: "PreToolUse" });
  const text = out?.hookSpecificOutput?.additionalContext;
  return text ? { warn: text } : null;
}
