#!/usr/bin/env node
// Ask the owner (or a second approver) to approve production migrations by a tap in Telegram. AGENT-RUNNABLE.
//
//   node request.mjs request --project-ref <ref> --versions v1,v2 [--ttl-minutes 30] [--note "..."] [--requested-by "..."]
//   node request.mjs status <id>
//
// `request` only writes <git-common-dir>/maple/approvals/requests/<id>.json (status "pending"). It never talks to
// Telegram and never writes an approval: the owner-started approver process (bot.mjs) picks the request up, posts it
// to the paired approvers and, on a tap by one of them, writes the approval itself. docs/telegram-approvals.md
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { DEFAULT_TTL_MINUTES, gitCommonDir } from "../predeploy/migration-approval.mjs";
import { REQUEST_TTL_MINUTES, buildRequest, heartbeat, readApprovers, requestPath, requestStatus, requestsDir, writeJson } from "./lib.mjs";

const USAGE =
  `usage: node request.mjs request --project-ref <ref> --versions <v1,v2,...> [--ttl-minutes ${DEFAULT_TTL_MINUTES}] [--note "..."] [--requested-by "..."]\n` +
  "       node request.mjs status <id>";
const FALLBACK = "approve-prod-migration.mjs (the owner runs it in his own terminal)";

/** @returns {{ projectRef?: string, versions: string[], ttlMinutes: number, note?: string, requestedBy?: string }} */
export function parseRequestArgs(argv) {
  const out = { versions: [], ttlMinutes: DEFAULT_TTL_MINUTES };
  const value = (n, name) => { if (n >= argv.length) throw new Error(`${name} needs a value`); return argv[n]; };
  for (let n = 0; n < argv.length; n++) {
    const a = argv[n];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const name = eq < 0 ? a : a.slice(0, eq);
    const next = () => (eq < 0 ? value(++n, name) : a.slice(eq + 1));
    if (name === "--project-ref") out.projectRef = next();
    else if (name === "--versions") out.versions.push(...next().split(/[,\s]+/).filter(Boolean));
    else if (name === "--ttl-minutes") out.ttlMinutes = Number(next());
    else if (name === "--note") out.note = next();
    else if (name === "--requested-by") out.requestedBy = next();
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

/** Write a pending request. @returns the record. Throws a usage Error on bad input. */
export function createRequest(commonDir, input, { now = Date.now(), id = randomBytes(6).toString("hex") } = {}) {
  const record = buildRequest(input, { id, now });
  mkdirSync(requestsDir(commonDir), { recursive: true });
  writeJson(requestPath(commonDir, id), record);
  return record;
}

export function main(argv, { cwd = process.cwd(), out = (t) => process.stdout.write(`${t}\n`), err = (t) => process.stderr.write(`${t}\n`), now = Date.now() } = {}) {
  const [sub, ...rest] = argv;
  if (sub !== "request" && sub !== "status") { err(USAGE); return 2; }
  const common = gitCommonDir(cwd);
  if (!common) { err("refused: run this inside the project's git repository."); return 1; }

  if (sub === "status") {
    if (rest.length !== 1) { err(USAGE); return 2; }
    const s = requestStatus(common, rest[0], now);
    if (s.status === "unknown") { err(`no request ${rest[0]}`); return 2; }
    const r = s.record;
    if (s.status === "approved") out(`approved by ${r.by} at ${r.at}; the approval is valid until ${r.approvalExpiresAt}`);
    else if (s.status === "rejected") out(`rejected${r.by ? ` by ${r.by} at ${r.at}` : ""}${r.reason ? ` (${r.reason})` : ""}`);
    else if (s.status === "expired") out(`expired${r.reason ? ` (${r.reason})` : ""}`);
    else out(s.posted ? "pending (posted to Telegram, waiting for a tap)" : "pending (not posted yet)");
    return 0;
  }

  let record;
  try {
    record = createRequest(common, parseRequestArgs(rest), { now });
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  out(`request ${record.id}: waiting for a tap in Telegram (the request expires in ${REQUEST_TTL_MINUTES} minutes, at ${record.expiresAt})`);
  out(`check it with: node "${fileURLToPath(import.meta.url)}" status ${record.id}`);
  if (readApprovers(common).length === 0) {
    out(`NOTE: no approver is paired for this project, so nobody will see this request. Terminal fallback: ${FALLBACK}.`);
  } else if (!heartbeat(common, now).fresh) {
    out(`NOTE: the approver process is not running (no fresh heartbeat), so the request is NOT in Telegram yet. The owner starts it in his own terminal (docs/telegram-approvals.md). Terminal fallback: ${FALLBACK}.`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
