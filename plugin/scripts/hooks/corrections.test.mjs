#!/usr/bin/env node
// corrections helper (/repeated and /syscheck) contract. Real processes, real temp git repos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG = join(HERE, "..", "corrections", "log.mjs");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args], { encoding: "utf8" });
const root = mkdtempSync(join(tmpdir(), "corr-"));
git(root, "init", "-q"); writeFileSync(join(root, "a"), "x"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "i");
const log = (cwd, ...args) => spawnSync(process.execPath, [LOG, ...args], { cwd, encoding: "utf8", env: { ...process.env, CLAUDE_SESSION_ID: "" } });
const rows = () => readFileSync(join(root, ".maple", "corrections.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

try {
  t("add: appends the exact row shape and prints the id", () => {
    const r = log(root, "--kind", "repeated", "--session", "s1", "--problem", "hooks forgotten", "--suggested", "lint rule; fast; eslint-rules/x.js; asserts y; red/green");
    assert.equal(r.status, 0); assert.match(r.stdout.trim(), /^c-[0-9a-f]{8}$/);
    const [row] = rows();
    assert.deepEqual(Object.keys(row), ["id", "ts", "sessionId", "kind", "problem", "suggestedCheck", "status"]);
    assert.equal(row.kind, "repeated"); assert.equal(row.status, "suggested"); assert.equal(row.sessionId, "s1"); assert.equal(row.problem, "hooks forgotten");
  });
  t("syscheck kind is accepted; a worktree writes to the SAME file (git common dir)", () => {
    const wt = join(root, ".worktrees", "w");
    git(root, "worktree", "add", "-q", wt, "-b", "agent/w");
    assert.equal(log(wt, "--kind", "syscheck", "--session", "s2", "--problem", "p2", "--suggested", "gate step").status, 0);
    assert.equal(existsSync(join(wt, ".maple")), false);
    assert.deepEqual(rows().map((r) => r.kind), ["repeated", "syscheck"]);
  });
  t("update: --status built --check <path> flips the newest suggested row of the session", () => {
    const r = log(root, "--status", "built", "--check", "src/x.test.ts", "--session", "s1");
    assert.equal(r.status, 0);
    const [a, b] = rows();
    assert.equal(a.status, "built"); assert.equal(a.check, "src/x.test.ts"); assert.ok(a.updatedAt); assert.equal(b.status, "suggested");
  });
  t("update: --id targets a row; rejected needs no --check; built without --check is a usage error; unknown id exits 1", () => {
    const id = rows()[1].id;
    assert.equal(log(root, "--status", "rejected", "--id", id).status, 0);
    assert.equal(rows()[1].status, "rejected");
    assert.equal(log(root, "--status", "built", "--id", id).status, 2);
    assert.equal(log(root, "--status", "rejected", "--id", "c-00000000").status, 1);
    assert.equal(log(root, "--status", "weird").status, 2);
  });
  t("usage errors: bad kind, missing problem/suggested, stray argument, outside git", () => {
    assert.equal(log(root, "--kind", "nope", "--problem", "p", "--suggested", "s").status, 2);
    assert.equal(log(root, "--kind", "repeated", "--problem", "p").status, 2);
    assert.equal(log(root, "stray").status, 2);
    const plain = mkdtempSync(join(tmpdir(), "corr-nogit-"));
    assert.equal(log(plain, "--kind", "repeated", "--problem", "p", "--suggested", "s").status, 2);
    rmSync(plain, { recursive: true, force: true });
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${n} corrections checks passed`);
