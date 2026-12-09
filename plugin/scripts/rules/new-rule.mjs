#!/usr/bin/env node
// Scaffold a project-local lint/gate rule from a correction (D099, docs/correction-to-lint.md).
//
//   gate rule (plain script, any language file):
//     new-rule.mjs --type gate --name no-foo --fix "<one-line fix>" --pattern "<regex>" --bad "<bad line>" --good "<good line>" [--flags g|i] [--ext .ts,.tsx] [--dirs src,app] [--candidate <id>] [--dir <project root>]
//   ESLint rule (AST-aware):
//     new-rule.mjs --type eslint --name no-foo --fix "<one-line fix>" --selector "<esquery>" --bad "<bad code>" --good "<good code>" [--candidate <id>] [--dir <project root>]
//
// --candidate <id> takes problem/example/fix from .maple/corrections.jsonl (override any with the flags) and, once the
// rule's red/green test passes, marks the candidate built. Files written (never overwritten):
//   gate:   <root>/scripts/rules/<name>.mjs + <name>.test.mjs
//   eslint: <root>/eslint-rules/<name>.mjs + <name>.test.mjs
//   both:   <root>/scripts/rules/registry.json gets {name,type,file,candidate} so sweep-violations.mjs finds it.
// The generated test runs once; if it is not red-on-bad / green-on-good the scaffold is rolled back (exit 1).
// Exit 0 ok, 1 refused or test failed, 2 usage.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main as corrections } from "../corrections/log.mjs";
import { correctionsPath, readRows } from "../reminders/store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TPL = join(HERE, "..", "..", "templates", "rules");

export const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) return { error: `unexpected argument: ${argv[i]}` };
    const v = argv[i + 1];
    if (v === undefined) return { error: `${argv[i]} needs a value` };
    o[argv[i].slice(2)] = v;
    i++;
  }
  return { o };
}

const fill = (tpl, vars) => tpl.replace(/__([A-Z]+)__/g, (m, k) => (k in vars ? vars[k] : m));
const js = (s) => JSON.stringify(s);

/** One line, imperative, <= 200 chars: what the agent reads when it breaks the rule. */
export function checkFix(fix) {
  if (!fix?.trim()) return "the rule needs a one-line fix (--fix, or a candidate with a fix)";
  if (/\r|\n/.test(fix.trim())) return "the fix must be ONE line";
  if (fix.trim().length > 200) return "the fix must be 200 characters or fewer";
  return null;
}

/** @returns {{code:number, stdout:string, stderr:string}} */
export function main(argv) {
  const { o, error } = parse(argv);
  const fail = (code, msg) => ({ code, stdout: "", stderr: `new-rule: ${msg}\n` });
  if (error) return fail(2, error);
  if (!["gate", "eslint"].includes(o.type)) return fail(2, "--type must be gate|eslint");
  if (!o.name || !NAME_RE.test(o.name)) return fail(2, "--name must be kebab-case, e.g. no-raw-fetch");
  const root = resolve(o.dir || process.cwd());

  let cand = null;
  if (o.candidate) {
    const path = correctionsPath(root);
    cand = path ? readRows(path).find((r) => r.id === o.candidate) : null;
    if (!cand) return fail(1, `no candidate ${o.candidate} in .maple/corrections.jsonl`);
  }
  const fix = (o.fix ?? cand?.fix ?? "").trim();
  const bad = o.bad ?? cand?.example;
  const good = o.good;
  const bad_ = checkFix(fix);
  if (bad_) return fail(2, bad_);
  if (!bad || !good) return fail(2, "--bad and --good are required (a candidate's example can stand in for --bad); they become the red/green test");

  const dir = o.type === "gate" ? join(root, "scripts", "rules") : join(root, "eslint-rules");
  const file = join(dir, `${o.name}.mjs`);
  const testFile = join(dir, `${o.name}.test.mjs`);
  const registryFile = join(root, "scripts", "rules", "registry.json");
  if (existsSync(file) || existsSync(testFile)) return fail(1, `${o.name} already exists; refusing to overwrite`);

  const vars = { NAME: o.name, FIX: js(fix), BAD: js(bad), GOOD: js(good) };
  if (o.type === "gate") {
    if (!o.pattern) return fail(2, "--type gate needs --pattern <regex>");
    const flags = o.flags ?? "";
    let re;
    try { re = new RegExp(o.pattern, flags); } catch (e) { return fail(2, `--pattern is not a valid regex: ${e.message}`); }
    if (!re.test(bad)) return fail(1, "the pattern does not match the bad example; the rule would never fire");
    if (re.test(good)) return fail(1, "the pattern also matches the good example; it would flag the fix");
    const exts = (o.ext ?? ".ts,.tsx,.js,.jsx,.mjs").split(",").map((e) => e.trim()).filter(Boolean);
    Object.assign(vars, { DIRS: js((o.dirs ?? ".").split(",").map((d) => d.trim()).filter(Boolean)), PATTERN: js(o.pattern), FLAGS: js(flags), EXTENSIONS: js(exts) });
  } else {
    if (!o.selector) return fail(2, "--type eslint needs --selector <esquery>, e.g. 'CallExpression[callee.name=\"fetch\"]'");
    Object.assign(vars, { MESSAGE: js(`${o.name}: ${fix}`), SELECTOR: js(o.selector), DESCRIPTION: js(cand?.problem ?? fix) });
  }

  const [ruleTpl, testTpl] = o.type === "gate" ? ["gate-rule.mjs.tpl", "gate-rule.test.mjs.tpl"] : ["eslint-rule.mjs.tpl", "eslint-rule.test.mjs.tpl"];
  mkdirSync(dir, { recursive: true });
  mkdirSync(dirname(registryFile), { recursive: true });
  const priorRegistry = existsSync(registryFile) ? readFileSync(registryFile, "utf8") : null;
  writeFileSync(file, fill(readFileSync(join(TPL, ruleTpl), "utf8"), vars));
  writeFileSync(testFile, fill(readFileSync(join(TPL, testTpl), "utf8"), vars));
  const registry = priorRegistry ? JSON.parse(priorRegistry) : [];
  const rel = (p) => p.slice(root.length + 1).replaceAll("\\", "/");
  registry.push({ name: o.name, type: o.type, file: rel(file), ...(o.candidate ? { candidate: o.candidate } : {}) });
  writeFileSync(registryFile, JSON.stringify(registry, null, 2) + "\n");

  const t = spawnSync(process.execPath, [testFile], { encoding: "utf8", cwd: root });
  if (t.status !== 0) {
    rmSync(file, { force: true });
    rmSync(testFile, { force: true });
    if (priorRegistry === null) rmSync(registryFile, { force: true }); else writeFileSync(registryFile, priorRegistry);
    return fail(1, `the generated red/green test failed; scaffold rolled back.\n${(t.stderr || t.stdout).trim()}`);
  }

  let note = "";
  if (o.candidate) {
    const r = corrections(["--status", "built", "--id", o.candidate, "--check", rel(file), "--cwd", root]);
    note = r.code === 0 ? `candidate ${o.candidate} marked built\n` : `warning: could not mark ${o.candidate} built: ${r.stderr.trim()}\n`;
  }
  const wire = o.type === "gate"
    ? `wire it into the project's gate (fast tier): node scripts/rules/${o.name}.mjs`
    : `wire it into eslint.config.mjs: import rule from "./eslint-rules/${o.name}.mjs"; plugins: { local: { rules: { "${o.name}": rule } } }; rules: { "local/${o.name}": "error" }`;
  return {
    code: 0,
    stdout: `created ${rel(file)} and ${rel(testFile)}; red/green test passed\n${note}next: ${wire}\nthen list old violations to clean up: node <plugin>/scripts/rules/sweep-violations.mjs\n`,
    stderr: "",
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const r = main(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
