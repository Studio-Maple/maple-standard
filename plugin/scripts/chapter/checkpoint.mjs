// Builds the deterministic PreCompact checkpoint (docs/chapter-end.md): branch, recent commits, uncommitted files, open
// missions (best effort) and the last in-progress task. Pure-ish: every external call (git, missions) is injectable so the
// tests never touch a network or a real credential store. Never throws; each section degrades to a "(unavailable: why)" line.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLines, readHead, readTail } from "./lib.mjs";

const SECRET = fileURLToPath(new URL("../secrets/maple-secret.mjs", import.meta.url));
const FETCH = fileURLToPath(new URL("./fetch-missions.mjs", import.meta.url));
export const MAX_COMMITS = 20;
export const FALLBACK_COMMITS = 10;
export const MAX_FILES = 40;
export const MISSIONS_BUDGET_MS = 2500;

const gitOut = (cwd, args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 3000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** ISO timestamp of the first transcript row that has one (the session start), or null. */
export function sessionStart(transcriptPath) {
  for (const r of parseLines(readHead(transcriptPath).split("\n").slice(0, 20).join("\n"))) {
    if (typeof r.timestamp === "string" && !Number.isNaN(Date.parse(r.timestamp))) return r.timestamp;
  }
  return null;
}

/** The in-progress item of the LAST TodoWrite call in the transcript tail, or null. */
export function lastTaskInProgress(transcriptPath) {
  let todos = null;
  for (const r of parseLines(readTail(transcriptPath))) {
    if (r.type !== "assistant" || r.isSidechain === true) continue;
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (c?.type === "tool_use" && c.name === "TodoWrite" && Array.isArray(c.input?.todos)) todos = c.input.todos;
    }
  }
  if (!todos) return null;
  const cur = todos.find((t) => t?.status === "in_progress");
  return cur ? String(cur.activeForm || cur.content || "").slice(0, 200) || null : null;
}

/** Default missions source: the desk's loopback API through the maple-secret wrapper. { items } | { skip: why }. */
export function spawnMissions(top, root) {
  let desk = null;
  for (const base of [top, root]) {
    const p = join(base, ".maplelens", "desk.json");
    if (!existsSync(p)) continue;
    try { desk = JSON.parse(readFileSync(p, "utf8")); break; } catch { /* try the next */ }
  }
  if (!desk) return { skip: "no .maplelens/desk.json" };
  // Least privilege: only a READ-scope credential named by the desk config is ever used. A desk that names only a write
  // credential gets no missions section; the write token is never touched.
  if (typeof desk.api !== "string" || typeof desk.localReadCredential !== "string" || !desk.localReadCredential) return { skip: "desk.json names no read-scope credential (localReadCredential)" };
  const r = spawnSync(
    process.execPath,
    [SECRET, "run", "--env", `DESK_TOKEN=${desk.localReadCredential}`, "--", process.execPath, FETCH],
    { input: JSON.stringify({ api: desk.api }), encoding: "utf8", timeout: MISSIONS_BUDGET_MS, windowsHide: true },
  );
  if (r.error) return { skip: "desk did not answer in time" };
  if (r.status === 2) return { skip: "desk credential not found" };
  if (r.status !== 0) return { skip: `desk unreachable (exit ${r.status})` };
  try {
    return { items: JSON.parse(String(r.stdout).trim().split("\n").pop()).items ?? [] };
  } catch {
    return { skip: "desk answer unreadable" };
  }
}

/** Collect the facts. `deps`: git(args)->string|null, missions()->{items}|{skip}. */
export function collect({ cwd, top, root, transcriptPath }, deps = {}) {
  const git = deps.git ?? ((a) => gitOut(top || cwd, a));
  const start = sessionStart(transcriptPath);
  const branch = git(["branch", "--show-current"]) || git(["rev-parse", "--short", "HEAD"]);
  // Filter by commit time here (git's --since approxidate clamps far-future / odd dates instead of excluding them).
  const log = git(["log", "--format=%ct %h %s", "-n", "200"]);
  const rows = log ? log.split("\n").filter(Boolean).map((l) => ({ ct: Number(l.slice(0, l.indexOf(" "))) * 1000, line: l.slice(l.indexOf(" ") + 1) })) : [];
  const since = start ? Date.parse(start) : NaN;
  let commits = Number.isNaN(since) ? [] : rows.filter((r) => r.ct >= since).slice(0, MAX_COMMITS).map((r) => r.line);
  let commitsNote = start ? `since session start (${start})` : null;
  if (!commits.length) {
    commits = rows.slice(0, FALLBACK_COMMITS).map((r) => r.line);
    commitsNote = start ? `none since session start; last ${FALLBACK_COMMITS}` : `session start unknown; last ${FALLBACK_COMMITS}`;
  }
  const status = git(["status", "--porcelain"]);
  let missions;
  try {
    missions = (deps.missions ?? (() => spawnMissions(top, root)))();
  } catch {
    missions = { skip: "missions lookup failed" };
  }
  return {
    branch: branch ?? null,
    commits,
    commitsNote,
    uncommitted: status ? status.split("\n").filter(Boolean) : [],
    missions,
    task: lastTaskInProgress(transcriptPath),
  };
}

/** Render the checkpoint markdown. */
export function render(facts, meta) {
  const L = [];
  L.push("# Chapter checkpoint (automatic, PreCompact)", "");
  L.push(`- session: ${meta.sessionId}`, `- written: ${meta.ts}`, `- trigger: ${meta.trigger ?? "unknown"}`);
  if (meta.tokens) L.push(`- context at compaction: about ${Math.round(meta.tokens / 1000)}K tokens (estimate)`);
  L.push(`- project: ${meta.top ?? meta.cwd}`, `- branch: ${facts.branch ?? "(unknown)"}`, "");
  L.push(`## Last task in progress`, "", facts.task ? `- ${facts.task}` : "- (not determinable: no in-progress TodoWrite item)", "");
  L.push(`## Commits (${facts.commitsNote ?? "unavailable"})`, "");
  L.push(...(facts.commits.length ? facts.commits.map((c) => `- ${c}`) : ["- (none)"]), "");
  const files = facts.uncommitted;
  L.push(`## Uncommitted files (${files.length})`, "");
  L.push(...(files.length ? files.slice(0, MAX_FILES).map((f) => `- ${f}`) : ["- (clean)"]));
  if (files.length > MAX_FILES) L.push(`- ... and ${files.length - MAX_FILES} more`);
  if (facts.missions?.items) { // no desk, no read credential or no answer: the whole section is dropped (reason is in the events log)
    L.push("", "## Open missions", "");
    L.push(...(facts.missions.items.length ? facts.missions.items.map((m) => `- ${m.id} [${m.status}] ${m.title}`) : ["- (none)"]));
  }
  L.push("", "This file is written by the PreCompact hook even when /session-end (chapter) was skipped. /session-end chapter reads it for the resume note.", "");
  return L.join("\n");
}
