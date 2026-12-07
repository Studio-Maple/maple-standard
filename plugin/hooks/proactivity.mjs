#!/usr/bin/env node
// Stop hook (BETA, opt-in) — "postpone guard". Catches a session that defers work ("later", "next session",
// "בהמשך") without either naming a hard gate or scheduling a reminder.
//
// Inert unless the project's maple.config.json (at the git toplevel of the hook's cwd) has a `proactivity` block:
//   "proactivity": { "mode": "warn"|"block", "reminders": ".maple/reminders.jsonl", "events": ".maple/proactivity-events.jsonl",
//                    "board": { "url": "https://…", "tokenCredential": "<name>" } }   (board optional)
// reminders/events resolve against the git COMMON dir's parent (the main checkout), so every worktree shares them.
// A deferral is fine when the message carries  [gate: owner|prod-deploy|recordings|live-calls|customer-data|cost|secrets|ui-ux|feature]
// or  [remind: <ISO or YYYY-MM-DD HH:MM Asia/Jerusalem> | <what>]  (the latter also files a reminder).
// Docs: docs/proactivity.md. Output: warn -> {"systemMessage"}; block -> {"decision":"block","reason"} once per turn
// (stop_hook_active downgrades to a warning). Fail OPEN everywhere: any error -> stderr, exit 0.
// Reads only the transcript, maple.config.json and the two .maple/ files; never .env*.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addReminder, appendLine, loadProactivity, parseDue } from "../scripts/reminders/store.mjs";
import { lastAssistantText } from "./claimed-green.mjs";

const SNIPPET_MAX = 120;
export const GATES = ["owner", "prod-deploy", "recordings", "live-calls", "customer-data", "cost", "secrets", "ui-ux", "feature"];

const B = "(?<![\\p{L}\\p{N}_])"; // word boundaries that understand Hebrew
const E = "(?![\\p{L}\\p{N}_])";
// Deferral phrases (EN + HE). "later" is not a deferral in "later than"; "after X we'll" = sequencing a promise.
const DEFERRAL_SOURCES = [
  `later(?!\\s+than)`, `next\\s+session`, `follow[-\\s]?ups?`, `for\\s+now`, `let(?:'s|\\u2019s|\\s+us)\\s+wait`, `hold(?:ing)?\\s+off`,
  `postpon(?:e|es|ed|ing)`, `defer(?:s|red|ring)?`, `after\\b[^.!?\\n]{1,60}?\\bwe(?:'ll|\\u2019ll|\\s+will)`,
  `[\\u05d5]?\\u05d1\\u05d4\\u05de\\u05e9\\u05da`, // בהמשך
  `\\u05e0\\u05d7\\u05db\\u05d4`, // נחכה
  `\\u05d0\\u05d7\\u05e8\\s+\\u05db\\u05da`, // אחר כך
  `\\u05d1\\u05e4\\u05e2\\u05dd\\s+\\u05d4\\u05d1\\u05d0\\u05d4`, // בפעם הבאה
  `\\u05e0\\u05d3\\u05d7\\u05d4`, // נדחה
  `\\u05dc\\u05d0\\s+\\u05e2\\u05db\\u05e9\\u05d9\\u05d5`, // לא עכשיו
];
const DEFERRAL_RE = new RegExp(`${B}(?:${DEFERRAL_SOURCES.join("|")})${E}`, "giu");
// An obvious negation right before the phrase (at most one word between): "not later", "no follow-up", "never defer",
// "without postponing", "nothing to defer", "don't postpone", Hebrew לא / אין.
const NEGATION_RE = /(?:^|[^\p{L}\p{N}_])(?:not|never|no|n't|cannot|without|nothing\s+to|לא|אין)\s+(?:\S+\s+)?$/iu;
const NEGATION_TAIL_RE = /n['’]t\s+(?:\S+\s+)?$/i;

const GATE_RE = new RegExp(`\\[gate:\\s*(${GATES.join("|")})\\s*\\]`, "i");
const REMIND_RE = /\[remind:\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]/gi;

const collapse = (s) => s.replace(/\s+/g, " ").trim();
const blank = (m) => m.replace(/[^\n]/g, " ");

/** Replace code blocks, inline code and quoted spans with spaces (same length) so quoted deferrals are not flagged. */
export function maskQuoted(text) {
  return text
    .replace(/```[\s\S]*?```/g, blank)
    .replace(/`[^`\n]+`/g, blank)
    .replace(/"[^"\n]{1,200}"/g, blank)
    .replace(/“[^”\n]{1,200}”/g, blank);
}

/** Deferral hits in `text`: [{ phrase, snippet }], negated and quoted ones skipped. */
export function detectDeferrals(text) {
  const hits = [];
  if (typeof text !== "string" || !text) return hits;
  const masked = maskQuoted(text);
  for (const m of masked.matchAll(DEFERRAL_RE)) {
    const before = masked.slice(Math.max(0, m.index - 40), m.index);
    if (NEGATION_RE.test(before) || NEGATION_TAIL_RE.test(before)) continue;
    const pad = Math.max(0, Math.floor((SNIPPET_MAX - m[0].length) / 2));
    const snippet = collapse(text.slice(Math.max(0, m.index - pad), m.index + m[0].length + pad)).slice(0, SNIPPET_MAX);
    hits.push({ phrase: m[0], snippet });
  }
  return hits;
}

/** Gate tags and valid reminder markers. A marker with an unparsable due time is returned in `invalid`. */
export function parseMarkers(text) {
  const out = { gates: [], reminders: [], invalid: [] };
  if (typeof text !== "string") return out;
  const g = text.match(new RegExp(GATE_RE.source, "gi"));
  if (g) out.gates = g.map((x) => x.replace(/\[gate:\s*|\s*\]/gi, "").toLowerCase());
  for (const m of text.matchAll(REMIND_RE)) {
    const dueMs = parseDue(m[1]);
    const what = collapse(m[2]);
    if (Number.isNaN(dueMs) || !what) out.invalid.push(m[0]);
    else out.reminders.push({ dueMs, what });
  }
  return out;
}

/**
 * Core. Returns { out, newReminders } where out is an object to print as JSON (or null) and newReminders are the
 * reminders created this time (for the optional board hook-out).
 */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const pc = loadProactivity(cwd);
  if (!pc) return { out: null, newReminders: [] }; // inert without opt-in

  let text = input?.transcript_path ? lastAssistantText(input.transcript_path) : "";
  if (!text && typeof input?.last_assistant_message === "string") text = input.last_assistant_message;
  const now = deps.now ? deps.now() : new Date();
  const sessionId = input?.session_id ?? null;

  const markers = parseMarkers(text);
  const newReminders = [];
  for (const r of markers.reminders) {
    try {
      const res = addReminder(pc.remindersPath, { sessionId, cwd, dueMs: r.dueMs, what: r.what, now });
      if (res?.created) newReminders.push(res.reminder);
    } catch (e) {
      process.stderr.write(`proactivity: could not write reminder (${e?.message ?? e})\n`);
    }
  }

  const deferrals = detectDeferrals(text);
  const exempt = markers.gates.length > 0 || markers.reminders.length > 0;
  let verdict = "ok";
  if (markers.reminders.length) verdict = "reminder-created";
  else if (deferrals.length && !exempt) verdict = "deferral-unmarked";

  let out = null;
  let firedBlock = false;
  if (verdict === "deferral-unmarked") {
    const reason = `proactivity (beta): you postponed '${deferrals[0].snippet}'. Is there a way to do it now? Do it, or name the gate [gate: ${GATES.join("|")}] and add [remind: <when> | <what>].`;
    firedBlock = pc.mode === "block" && !input?.stop_hook_active;
    out = firedBlock ? { decision: "block", reason } : { systemMessage: reason };
  }

  try {
    const snippet = deferrals[0]?.snippet ?? (markers.reminders[0] ? collapse(`[remind: ${markers.reminders[0].what}]`).slice(0, SNIPPET_MAX) : "");
    appendLine(pc.eventsPath, { ts: now.toISOString(), sessionId, verdict, snippet, mode: pc.mode, firedBlock });
  } catch (e) {
    process.stderr.write(`proactivity: could not write events (${e?.message ?? e})\n`);
  }
  return { out, newReminders, board: pc.board };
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
  process.stdin.on("end", async () => {
    try {
      const input = JSON.parse(buf);
      const { out, newReminders, board } = run(input);
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
      if (board && newReminders.length) {
        const { postToBoard } = await import("../scripts/reminders/board.mjs");
        for (const r of newReminders) await postToBoard(r, board);
      }
    } catch (e) {
      process.stderr.write(`proactivity: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
