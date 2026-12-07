#!/usr/bin/env node
// PreCompact hook - "checkpoint" (docs/chapter-end.md, D092). Before a compaction (auto or manual) it writes a
// deterministic checkpoint, even when the model skipped /session-end: branch, recent commits, uncommitted files, open
// missions (when a MapleLens desk is resolvable), last in-progress task. File: <main checkout>/.maple/checkpoints/<session>.md
// (gitignored plugin state dir, shared by every worktree). It also re-arms the chapter trigger for this session.
// FAIL OPEN, always: any error is logged to .maple/chapter-events.jsonl and stderr, the exit code stays 0 and nothing
// is printed, so a compaction is never blocked. Bounded: git calls 3 s each, missions lookup 2.5 s, hook timeout 20 s.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLine, git, mainRoot } from "../scripts/reminders/store.mjs";
import { collect, render } from "../scripts/chapter/checkpoint.mjs";
import { atomicWrite, checkpointPath, defaultStateDir, EVENTS, measureTranscript, resetState } from "../scripts/chapter/lib.mjs";

/** Returns { written: path|null, error?: string }. `deps` is passed to collect() (git, missions) and now(). */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const root = deps.root ?? mainRoot(cwd);
  const sid = typeof input?.session_id === "string" && input.session_id ? input.session_id : null;
  if (!root || !sid) return { written: null, error: "no git root or session id" };
  const ts = (deps.now ? deps.now() : new Date()).toISOString();
  const log = (verdict, extra = {}) => {
    try { appendLine(resolve(root, EVENTS), { ts, event: "PreCompact", sessionId: sid, verdict, ...extra }); } catch { /* best effort */ }
  };
  try {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]) || cwd;
    const facts = collect({ cwd, top, root, transcriptPath: input?.transcript_path }, deps);
    const { tokens } = measureTranscript(input?.transcript_path);
    const path = checkpointPath(root, sid);
    atomicWrite(path, render(facts, { sessionId: sid, ts, trigger: input?.trigger, tokens, top, cwd }));
    try { resetState(deps.stateDir ?? defaultStateDir(), sid); } catch { /* the trigger also re-arms itself */ }
    log("checkpoint", { trigger: input?.trigger ?? null, tokens, missions: facts.missions?.items ? "ok" : (facts.missions?.skip ?? "skipped") });
    return { written: path };
  } catch (e) {
    log("error", { error: String(e?.message ?? e).slice(0, 200) });
    return { written: null, error: String(e?.message ?? e) };
  }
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
      const r = run(JSON.parse(buf));
      if (r.error) process.stderr.write(`precompact-checkpoint: failing open (${r.error})\n`);
    } catch (e) {
      process.stderr.write(`precompact-checkpoint: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
