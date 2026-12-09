#!/usr/bin/env node
// Correction-to-lint loop contract: candidate capture, rule generation (gate + eslint) with its red/green test,
// rollback on a bad pattern, and the violation sweep. Real processes, real temp dirs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main as corrections } from "../corrections/log.mjs";
import { main as newRule } from "./new-rule.mjs";
import { format, sweep } from "./sweep-violations.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...a], { encoding: "utf8" });

// A temp git repo (its own .maple/corrections.jsonl, never the real one) for the gate-rule + candidate path.
const proj = mkdtempSync(join(tmpdir(), "rules-"));
git(proj, "init", "-q"); writeFileSync(join(proj, "a.txt"), "x"); git(proj, "add", "-A"); git(proj, "commit", "-q", "-m", "i");
// A scratch dir inside the repo (gitignored .maple/) so the generated eslint test can resolve `eslint`.
mkdirSync(join(REPO, ".maple"), { recursive: true });
const scratch = mkdtempSync(join(REPO, ".maple", "rules-eslint-"));

try {
  await t("candidate kind needs problem, example and fix; stores them; list filters", () => {
    assert.equal(corrections(["--kind", "candidate", "--problem", "p", "--cwd", proj]).code, 2);
    const r = corrections(["--kind", "candidate", "--problem", "console.log left in services", "--example", "console.log(x)", "--fix", "use logger.info instead of console.log", "--cwd", proj]);
    assert.equal(r.code, 0);
    const rows = corrections(["--list", "true", "--kind", "candidate", "--cwd", proj]).stdout.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].fix, "use logger.info instead of console.log"); assert.equal(rows[0].seen, 2); assert.equal(rows[0].status, "suggested");
    assert.equal(corrections(["--list", "true", "--status", "built", "--cwd", proj]).stdout, "");
  });

  await t("gate rule from a candidate: files, registry, red/green test, candidate marked built", () => {
    const id = JSON.parse(corrections(["--list", "true", "--cwd", proj]).stdout.trim()).id;
    const r = newRule(["--type", "gate", "--name", "no-console-log", "--candidate", id, "--pattern", "console\\.log\\(", "--good", "logger.info(x)", "--ext", ".ts", "--dir", proj]);
    assert.equal(r.code, 0, r.stderr);
    for (const f of ["scripts/rules/no-console-log.mjs", "scripts/rules/no-console-log.test.mjs", "scripts/rules/registry.json"]) assert.ok(existsSync(join(proj, f)), f);
    assert.deepEqual(JSON.parse(readFileSync(join(proj, "scripts/rules/registry.json"), "utf8")), [{ name: "no-console-log", type: "gate", file: "scripts/rules/no-console-log.mjs", candidate: id }]);
    const row = JSON.parse(corrections(["--list", "true", "--status", "built", "--cwd", proj]).stdout.trim());
    assert.equal(row.id, id); assert.equal(row.check, "scripts/rules/no-console-log.mjs");
  });

  await t("the generated gate script exits 1 with file:line and the one-line fix; exemption needs a reason", () => {
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "src", "a.ts"), "const a = 1;\nconsole.log(a);\n");
    writeFileSync(join(proj, "src", "b.ts"), "// maple-allow(no-console-log): boot banner\nconsole.log(1);\n");
    const r = spawnSync(process.execPath, [join(proj, "scripts/rules/no-console-log.mjs"), proj], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^src\/a\.ts:2: no-console-log: use logger\.info instead of console\.log$/m);
    assert.ok(!r.stderr.includes("b.ts"), "the exempted line is not reported");
  });

  await t("sweep lists old violations per rule, --clean when none", async () => {
    const res = await sweep(proj);
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0].file, "src/a.ts");
    assert.match(format(res), /no-console-log: 1 violation\(s\)\n  src\/a\.ts:2: no-console-log: use logger[^\n]*\ntotal: 1\n/);
    writeFileSync(join(proj, "src", "a.ts"), "const a = 1;\n");
    assert.match(format(await sweep(proj)), /clean: no old examples left/);
    assert.equal((await sweep(tmpdir() + "/definitely-not-a-project")).rules.length, 0);
  });

  await t("sweep output is sorted by rule, file, line and ends in a total", async () => {
    writeFileSync(join(proj, "src", "z.ts"), "console.log(1);\nconsole.log(2);\n");
    writeFileSync(join(proj, "src", "a.ts"), "\n\nconsole.log(0);\n");
    const lines = format(await sweep(proj)).trim().split("\n").slice(1);
    assert.deepEqual(lines.map((l) => l.trim().split(": ")[0]), ["src/a.ts:3", "src/z.ts:1", "src/z.ts:2", "total"]);
  });

  await t("refusals: bad name, multi-line fix, pattern that misses the bad example or hits the good one, duplicate", () => {
    const base = ["--type", "gate", "--pattern", "foo", "--bad", "foo()", "--good", "bar()", "--fix", "use bar", "--dir", proj];
    const with_ = (...o) => { const m = new Map(); const a = [...base]; for (let i = 0; i < o.length; i += 2) { const k = a.indexOf(o[i]); if (k >= 0) a[k + 1] = o[i + 1]; else a.push(o[i], o[i + 1]); } return a; };
    assert.equal(newRule(with_("--name", "Bad_Name")).code, 2);
    assert.equal(newRule(["--name", "x-one", ...with_("--fix", "line one\nline two")]).code, 2);
    assert.equal(newRule(["--name", "x-two", ...with_("--pattern", "zzz")]).code, 1);
    assert.equal(newRule(["--name", "x-three", ...with_("--good", "foo(1)")]).code, 1);
    assert.equal(newRule(["--name", "no-console-log", ...base]).code, 1);
    assert.ok(!existsSync(join(proj, "scripts/rules/x-two.mjs")), "a refused rule leaves no files");
  });

  await t("eslint rule: scaffold passes its own RuleTester red/green test and is registered", () => {
    const r = newRule(["--type", "eslint", "--name", "no-eval-call", "--selector", "CallExpression[callee.name=\"eval\"]", "--fix", "call a named function instead of eval", "--bad", "eval(x)", "--good", "run(x)", "--dir", scratch]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(scratch, "eslint-rules/no-eval-call.mjs")));
    assert.match(readFileSync(join(scratch, "eslint-rules/no-eval-call.mjs"), "utf8"), /violation: "no-eval-call: call a named function instead of eval"/);
    assert.equal(JSON.parse(readFileSync(join(scratch, "scripts/rules/registry.json"), "utf8"))[0].type, "eslint");
  });

  await t("eslint rule with a selector that never fires is rolled back", () => {
    const r = newRule(["--type", "eslint", "--name", "never-fires", "--selector", "DebuggerStatement", "--fix", "remove the debugger statement", "--bad", "eval(x)", "--good", "run(x)", "--dir", scratch]);
    assert.equal(r.code, 1);
    assert.ok(!existsSync(join(scratch, "eslint-rules/never-fires.mjs")), "rolled back");
    assert.equal(JSON.parse(readFileSync(join(scratch, "scripts/rules/registry.json"), "utf8")).length, 1, "registry restored");
  });
} finally {
  rmSync(proj, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${n} rules checks passed`);
