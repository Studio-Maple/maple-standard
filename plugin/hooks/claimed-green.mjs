#!/usr/bin/env node
// Stop hook (BETA, opt-in) — "claimed-green". Catches a session that tells the owner a gate passed
// ("ci:local is green") when the gate's own ledger has no passing row for the current commit.
//
// Inert unless the project's maple.config.json (at the git toplevel of the hook's cwd) has a `claimedGreen` block:
//   "claimedGreen": { "mode": "warn"|"block", "gates": ["ci:local","predeploy"],
//                     "ledger": ".maple/gate-runs.jsonl", "events": ".maple/claimed-green-events.jsonl" }
// (ledger/events default to those paths, relative to the git toplevel). Ledger rows: JSON lines
// {gate, head, exit, ts, logPath, cwd}. Docs: docs/claimed-green.md.
//
// Stop input (Claude Code hooks): session_id, transcript_path, cwd, stop_hook_active, last_assistant_message.
// Output: warn -> {"systemMessage"} exit 0; block -> {"decision":"block","reason"} exit 0 (never twice off the same
// stop: stop_hook_active true downgrades to a warning). Fail OPEN everywhere: any error -> stderr, exit 0.
// Never reads .env files or secrets: only the transcript, maple.config.json and the two .maple/ files.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_LEDGER = ".maple/gate-runs.jsonl";
export const DEFAULT_EVENTS = ".maple/claimed-green-events.jsonl";
const WINDOW = 60; // characters either side of the gate name
const SNIPPET_MAX = 120;

// Claim words. Longest first so "passed" wins over "pass". Boundaries are Unicode-letter aware (Hebrew).
const CLAIM_WORDS = ["all checks", "exit 0", "passing", "passed", "passes", "pass", "green", "ירוק", "עברו", "עבר"];
const CLAIM_RE = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${CLAIM_WORDS.map((w) => w.replace(/ /g, "\\s+")).join("|")})(?![\\p{L}\\p{N}_])`, "giu");
// An obvious negation immediately before the claim word (at most one word between): "not green", "isn't passing",
// "לא עבר", "לא ירוק", "never passed". "failed X" needs no rule: it contains no claim word.
const NEGATION_RE = /(?:^|[^\p{L}\p{N}_])(?:not|never|no|n't|cannot|without|לא)\s+(?:\S+\s+)?$/iu;
const NEGATION_TAIL_RE = /n't\s+(?:\S+\s+)?$/i;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const collapse = (s) => s.replace(/\s+/g, " ").trim();

/**
 * Find claims in `text`. For each gate: the first occurrence of the gate name with a non-negated claim word inside the
 * +-60 character window around it. Returns [{ gate, snippet }].
 */
export function detectClaims(text, gates) {
  const claims = [];
  if (typeof text !== "string" || !text) return claims;
  for (const gate of gates) {
    if (typeof gate !== "string" || !gate.trim()) continue;
    const nameRe = new RegExp(escapeRe(gate), "giu");
    let found = null;
    for (const m of text.matchAll(nameRe)) {
      const gs = m.index;
      const ge = gs + m[0].length;
      const ws = Math.max(0, gs - WINDOW);
      const we = Math.min(text.length, ge + WINDOW);
      // Mask the gate name itself so a gate called e.g. "pass-check" cannot claim on its own name.
      const win = text.slice(ws, gs) + " ".repeat(ge - gs) + text.slice(ge, we);
      for (const c of win.matchAll(CLAIM_RE)) {
        const before = win.slice(0, c.index);
        if (NEGATION_RE.test(before) || NEGATION_TAIL_RE.test(before)) continue;
        const cs = ws + c.index;
        const ce = cs + c[0].length;
        found = { gate, start: Math.min(gs, cs), end: Math.max(ge, ce) };
        break;
      }
      if (found) break;
    }
    if (found) {
      const pad = Math.max(0, Math.floor((SNIPPET_MAX - (found.end - found.start)) / 2));
      const snippet = collapse(text.slice(Math.max(0, found.start - pad), found.end + pad)).slice(0, SNIPPET_MAX);
      claims.push({ gate, snippet });
    }
  }
  return claims;
}

const shortSha = (s) => String(s).slice(0, 7);
const sameHead = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const [x, y] = a.length <= b.length ? [a, b] : [b, a];
  return x.length >= 7 && y.startsWith(x);
};

/** Parse JSONL leniently: bad lines are skipped. */
export function parseJsonl(raw) {
  const rows = [];
  for (const line of String(raw).split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object") rows.push(o);
    } catch {
      /* skip */
    }
  }
  return rows;
}

/** Verdict for one gate against ledger rows at `head`. Latest row wins (by ts, ties and bad ts: later in file). */
export function judgeGate(gate, rows, head) {
  let best = null;
  let bestT = NaN;
  for (const r of rows) {
    if (r.gate !== gate || !sameHead(r.head, head)) continue;
    const t = Date.parse(r.ts);
    if (best === null || Number.isNaN(t) || Number.isNaN(bestT) || t >= bestT) {
      best = r;
      bestT = t;
    }
  }
  if (!best) return { verdict: "no-run", ledgerState: `no run on HEAD ${shortSha(head)}` };
  const ok = Number(best.exit) === 0 && best.exit !== null && best.exit !== "" && best.exit !== undefined;
  return { verdict: ok ? "verified" : "mismatch", ledgerState: `exit ${best.exit} @${shortSha(best.head)}` };
}

/** Text of the last assistant message that has any text, from a transcript JSONL. "" when none/unreadable. */
export function lastAssistantText(transcriptPath) {
  let raw;
  try {
    raw = readFileSync(transcriptPath, "utf8");
  } catch {
    return "";
  }
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const role = o?.message?.role ?? o?.role ?? o?.type;
    if (role !== "assistant") continue;
    const content = o?.message?.content ?? o?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) text = content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
    if (text.trim()) return text;
  }
  return "";
}

const git = (cwd, args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : "";
};

const resolveIn = (top, p, dflt) => (typeof p === "string" && p.trim() ? (isAbsolute(p) ? p : resolve(top, p)) : resolve(top, dflt));

/**
 * Pure-ish core. Returns { out } where out is an object to print as JSON (or null).
 * @param {object} input hook input
 * @param {{now?: () => Date, head?: string}} [deps]
 */
export function run(input, deps = {}) {
  const cwd = input?.cwd || process.cwd();
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top) return { out: null };
  const cfgPath = join(top, "maple.config.json");
  if (!existsSync(cfgPath)) return { out: null };
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  } catch {
    return { out: null };
  }
  const cg = cfg?.claimedGreen;
  if (!cg || typeof cg !== "object") return { out: null }; // inert without opt-in
  const gates = Array.isArray(cg.gates) ? cg.gates.filter((g) => typeof g === "string" && g.trim()) : [];
  if (!gates.length) return { out: null };
  const mode = cg.mode === "block" ? "block" : "warn";

  let text = input?.transcript_path ? lastAssistantText(input.transcript_path) : "";
  if (!text && typeof input?.last_assistant_message === "string") text = input.last_assistant_message;
  const claims = detectClaims(text, gates);
  if (!claims.length) return { out: null };

  const head = deps.head ?? git(top, ["rev-parse", "HEAD"]);
  if (!head) return { out: null };
  let rows = [];
  try {
    rows = parseJsonl(readFileSync(resolveIn(top, cg.ledger, DEFAULT_LEDGER), "utf8"));
  } catch {
    /* missing ledger = no runs */
  }

  const results = claims.map((c) => ({ ...c, ...judgeGate(c.gate, rows, head) }));
  const bad = results.filter((r) => r.verdict !== "verified");
  const lines = bad.map((r) => `claimed-green (beta): you claimed ${r.gate} green, but the ledger shows ${r.ledgerState}.`);
  const fireBlock = bad.length > 0 && mode === "block" && !input?.stop_hook_active;

  let out = null;
  if (bad.length) {
    out = fireBlock
      ? { decision: "block", reason: `${lines.join("\n")}\nRe-run the gate through its recorder or correct the claim.` }
      : { systemMessage: lines.join("\n") };
  }

  try {
    const eventsPath = resolveIn(top, cg.events, DEFAULT_EVENTS);
    mkdirSync(dirname(eventsPath), { recursive: true });
    const ts = (deps.now ? deps.now() : new Date()).toISOString();
    const body = results
      .map((r) => JSON.stringify({ ts, sessionId: input?.session_id ?? null, gate: r.gate, claimSnippet: r.snippet, ledgerState: r.ledgerState, verdict: r.verdict, mode, firedBlock: fireBlock && r.verdict !== "verified" }))
      .join("\n");
    appendFileSync(eventsPath, body + "\n");
  } catch (e) {
    process.stderr.write(`claimed-green: could not write events (${e?.message ?? e})\n`);
  }
  return { out };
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
      process.stderr.write(`claimed-green: failing open (${e?.message ?? e})\n`);
    }
    process.exitCode = 0;
  });
}
