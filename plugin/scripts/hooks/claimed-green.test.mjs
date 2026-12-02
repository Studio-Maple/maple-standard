#!/usr/bin/env node
// claimed-green Stop hook contract (beta). Real process, real temp git repos. Plain node, exits non-zero on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectClaims } from "../../hooks/claimed-green.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "hooks", "claimed-green.mjs");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };

const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" });

/** A git repo with one commit; returns { root, head }. */
function repo(config) {
  const root = mkdtempSync(join(tmpdir(), "cg-"));
  git(root, "init", "-q");
  if (config !== undefined) writeFileSync(join(root, "maple.config.json"), JSON.stringify(config));
  writeFileSync(join(root, "a.txt"), "x");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  return { root, head: git(root, "rev-parse", "HEAD").stdout.trim() };
}
const ledger = (root, rows) => {
  mkdirSync(join(root, ".maple"), { recursive: true });
  writeFileSync(join(root, ".maple", "gate-runs.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
};
const transcript = (root, text) => {
  const p = join(root, "transcript.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", message: { role: "user", content: "go" } }),
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }),
  ].join("\n") + "\n");
  return p;
};
const hook = (input, raw) => spawnSync(process.execPath, [HOOK], { input: raw ?? JSON.stringify(input), encoding: "utf8", timeout: 20000 });
const events = (root) => {
  const p = join(root, ".maple", "claimed-green-events.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
};
const CFG = (mode = "warn") => ({ project: { name: "x", slug: "x" }, claimedGreen: { mode, gates: ["ci:local", "predeploy"] } });
const stop = (root, text, extra = {}) => ({ session_id: "s1", cwd: root, transcript_path: transcript(root, text), ...extra });
const clean = (root) => rmSync(root, { recursive: true, force: true });

t("inert without a claimedGreen key: no output, no events dir", () => {
  const { root } = repo({ project: { name: "x", slug: "x" } });
  const r = hook(stop(root, "ci:local is green"));
  assert.equal(r.status, 0); assert.equal(r.stdout, ""); assert.equal(existsSync(join(root, ".maple")), false);
  clean(root);
});

t("inert without any maple.config.json, and outside a git repo", () => {
  const { root } = repo(undefined);
  assert.equal(hook(stop(root, "ci:local is green")).stdout, "");
  const plain = mkdtempSync(join(tmpdir(), "cg-nogit-"));
  const r = hook({ cwd: plain, last_assistant_message: "ci:local is green" });
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  clean(root); clean(plain);
});

t("verified: passing row on HEAD -> silent, event logged", () => {
  const { root, head } = repo(CFG());
  ledger(root, [{ gate: "ci:local", head, exit: 0, ts: "2026-12-02T10:00:00Z" }]);
  const r = hook(stop(root, "Done. ci:local is green."));
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  const [e] = events(root);
  assert.equal(e.verdict, "verified"); assert.equal(e.gate, "ci:local"); assert.equal(e.firedBlock, false); assert.equal(e.sessionId, "s1");
  assert.match(e.ledgerState, /^exit 0 @/); assert.ok(e.claimSnippet.length <= 120); assert.ok(!Number.isNaN(Date.parse(e.ts)));
  clean(root);
});

t("mismatch: latest row on HEAD failed -> warn systemMessage", () => {
  const { root, head } = repo(CFG());
  ledger(root, [
    { gate: "ci:local", head, exit: 0, ts: "2026-12-02T09:00:00Z" },
    { gate: "ci:local", head, exit: 1, ts: "2026-12-02T10:00:00Z" },
    { gate: "ci:local", head: "0".repeat(40), exit: 0, ts: "2026-12-02T11:00:00Z" },
  ]);
  const r = hook(stop(root, "ci:local passed"));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, undefined);
  assert.equal(out.systemMessage, `claimed-green (beta): you claimed ci:local green, but the ledger shows exit 1 @${head.slice(0, 7)}.`);
  assert.equal(events(root)[0].verdict, "mismatch");
  clean(root);
});

t("no-run: no ledger at all, and a pass on a different head", () => {
  const { root, head } = repo(CFG());
  const r = hook(stop(root, "predeploy is green"));
  assert.match(JSON.parse(r.stdout).systemMessage, new RegExp(`predeploy green, but the ledger shows no run on HEAD ${head.slice(0, 7)}\\.`));
  assert.equal(events(root)[0].verdict, "no-run");
  ledger(root, [{ gate: "predeploy", head: "1".repeat(40), exit: 0, ts: "2026-12-02T10:00:00Z" }]);
  assert.equal(events(root).length, 1);
  assert.equal(JSON.parse(hook(stop(root, "predeploy is green")).stdout).systemMessage.includes("no run on HEAD"), true);
  clean(root);
});

t("negations are not claims", () => {
  const gates = ["ci:local"];
  for (const s of ["ci:local is not green", "ci:local is not passing yet", "ci:local never passed", "ci:local isn't green", "ci:local failed", "ci:local לא עבר", "ci:local לא ירוק"])
    assert.deepEqual(detectClaims(s, gates), [], s);
  for (const s of ["ci:local is green", "ci:local passed", "ci:local exit 0", "all checks pass on ci:local", "ci:local, all checks green", "CI:LOCAL GREEN"])
    assert.equal(detectClaims(s, gates).length, 1, s);
});

t("claim must be within 60 chars of the gate name; word boundaries respected", () => {
  assert.equal(detectClaims("ci:local ran. " + "x".repeat(80) + " green", ["ci:local"]).length, 0);
  assert.equal(detectClaims("ci:local greenhouse bypass", ["ci:local"]).length, 0);
  assert.equal(detectClaims("green " + "x".repeat(30) + " ci:local", ["ci:local"]).length, 1);
});

t("Hebrew claim words", () => {
  const { root, head } = repo(CFG());
  ledger(root, [{ gate: "ci:local", head, exit: 2, ts: "2026-12-02T10:00:00Z" }]);
  for (const text of ["ci:local ירוק", "ci:local עבר", "ci:local עברו בהצלחה"]) {
    const r = hook(stop(root, text));
    assert.match(JSON.parse(r.stdout).systemMessage, /exit 2/, text);
  }
  assert.equal(detectClaims("ci:local עבר", ["ci:local"]).length, 1);
  clean(root);
});

t("block mode: decision block with reason; firedBlock true", () => {
  const { root, head } = repo(CFG("block"));
  const r = hook(stop(root, "ci:local green and predeploy passed"));
  const out = JSON.parse(r.stdout);
  assert.equal(r.status, 0); assert.equal(out.decision, "block"); assert.equal(out.systemMessage, undefined);
  assert.match(out.reason, /you claimed ci:local green, but the ledger shows no run on HEAD/);
  assert.match(out.reason, /you claimed predeploy green/);
  assert.match(out.reason, /Re-run the gate through its recorder or correct the claim\.$/);
  const ev = events(root);
  assert.equal(ev.length, 2); assert.ok(ev.every((e) => e.firedBlock === true && e.mode === "block"));
  clean(root); void head;
});

t("block mode with stop_hook_active: warns, never blocks again", () => {
  const { root } = repo(CFG("block"));
  const r = hook(stop(root, "ci:local green", { stop_hook_active: true }));
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, undefined); assert.match(out.systemMessage, /claimed-green \(beta\)/);
  assert.equal(events(root)[0].firedBlock, false);
  clean(root);
});

t("block mode, verified claim: silent", () => {
  const { root, head } = repo(CFG("block"));
  ledger(root, [{ gate: "predeploy", head, exit: 0, ts: "2026-12-02T10:00:00Z" }]);
  assert.equal(hook(stop(root, "predeploy is green")).stdout, "");
  clean(root);
});

t("custom ledger/events paths are honoured", () => {
  const cfg = CFG(); cfg.claimedGreen.ledger = "ops/runs.jsonl"; cfg.claimedGreen.events = "ops/ev.jsonl";
  const { root, head } = repo(cfg);
  mkdirSync(join(root, "ops"));
  writeFileSync(join(root, "ops", "runs.jsonl"), JSON.stringify({ gate: "ci:local", head, exit: 0, ts: "2026-12-02T10:00:00Z" }) + "\n");
  assert.equal(hook(stop(root, "ci:local green")).stdout, "");
  assert.equal(JSON.parse(readFileSync(join(root, "ops", "ev.jsonl"), "utf8")).verdict, "verified");
  clean(root);
});

t("no claim in the message: silent, no events", () => {
  const { root } = repo(CFG());
  const r = hook(stop(root, "I edited some files."));
  assert.equal(r.stdout, ""); assert.equal(events(root).length, 0);
  clean(root);
});

t("fail open: malformed transcript, garbage stdin, bad config, bad ledger lines", () => {
  const { root, head } = repo(CFG("block"));
  const bad = join(root, "bad.jsonl");
  writeFileSync(bad, "{not json\n\u0000\u0001garbage\n");
  let r = hook({ session_id: "s", cwd: root, transcript_path: bad });
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  r = hook({ cwd: root, transcript_path: join(root, "missing.jsonl") });
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  r = hook(null, "this is not json");
  assert.equal(r.status, 0); assert.equal(r.stdout, ""); assert.match(r.stderr, /failing open/);
  mkdirSync(join(root, ".maple"), { recursive: true });
  writeFileSync(join(root, ".maple", "gate-runs.jsonl"), "garbage\n" + JSON.stringify({ gate: "ci:local", head, exit: 0, ts: "2026-12-02T10:00:00Z" }) + "\n");
  assert.equal(hook(stop(root, "ci:local green", { stop_hook_active: false })).stdout, "");
  writeFileSync(join(root, "maple.config.json"), "{ broken");
  r = hook(stop(root, "ci:local green"));
  assert.equal(r.status, 0); assert.equal(r.stdout, "");
  clean(root);
});

console.log(`\n${n} claimed-green tests passed`);
