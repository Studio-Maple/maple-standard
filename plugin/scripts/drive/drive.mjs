#!/usr/bin/env node
/**
 * drive.mjs - reusable per-app driver (D099, #T20).
 *   drive <feature> [--root <dir>] [--url <base>] [--cdp <endpoint>] [--ref <#T..|release>] [--env dev|prod]
 *                   [--app <name>] [--out <dir>] [--viewport mobile|tablet|desktop|WxH] [--snapshot]
 *                   [--screenshot <copy-path>] [--headed] [--list]
 * Opens the RUNNING app (never starts a server), runs the feature's steps from docs/feature-map.md and
 * writes the board proof to .maple/proof/<app>/<ref>/<capturedAt>/ (proof.json, proof.png, snapshot.yml,
 * steps.log). Prints proof.json on stdout, exits 1 on fail. No secrets: fill values never reach any output.
 * Doc: docs/drive.md.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  expandEnv, fsStamp, loadPlaywright, MAP_PATH, readDriveConfig, readFeatureMap, resolveBaseUrl, resolveTarget,
  parseViewport, safeRef, scrub,
} from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MASK_INPUTS = 'input[type="password"], input[type="email"], input[type="tel"]';
const PROOF_IGNORE = ".maple/proof/";

function driverId() {
  try {
    return `drive@${JSON.parse(readFileSync(join(HERE, "..", "..", ".claude-plugin", "plugin.json"), "utf8")).version}`;
  } catch {
    return "drive@unknown";
  }
}

function parseArgs(argv) {
  const o = { _: [], flags: {} };
  const withValue = new Set(["root", "url", "cdp", "screenshot", "ref", "env", "app", "out", "viewport"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      o.flags[k] = withValue.has(k) ? argv[++i] : true;
    } else o._.push(a);
  }
  return o;
}

function gitSha(root) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "unknown";
}

const git = (cwd, args) => {
  try {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 4000 });
    return { status: r.status, out: r.status === 0 ? String(r.stdout).trim() : "" };
  } catch {
    return { status: null, out: "" };
  }
};

/**
 * Where proof lives: the MAIN checkout's top level (parent of the git common dir, so a worktree and a sub-folder both
 * resolve to it), never the sub-folder or worktree drive ran from. A common dir not named .git (submodule, separate
 * git dir) falls back to that checkout's own top level. Outside git: root itself, inGit false.
 * The common dir is resolved against root by hand (no --path-format), so old git versions work too.
 */
export function proofHome(root) {
  if (!existsSync(root)) return { home: root, inGit: false };
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.out) return { home: root, inGit: false };
  const common = git(root, ["rev-parse", "--git-common-dir"]);
  const commonAbs = common.out ? resolve(root, common.out) : "";
  return { home: commonAbs && basename(commonAbs) === ".git" ? dirname(commonAbs) : resolve(top.out), inGit: true };
}

/** Keep .maple/proof/ out of git: append to the top-level .gitignore only when git does not already ignore it. Never in a sub-folder. */
export function ensureIgnored(home) {
  if (git(home, ["check-ignore", "-q", `${PROOF_IGNORE}x`]).status !== 1) return; // 0 = already ignored; other = git failed, leave it
  const gi = join(home, ".gitignore");
  const cur = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  appendFileSync(gi, `${cur && !cur.endsWith("\n") ? "\n" : ""}${PROOF_IGNORE}\n`);
}

/** Repo-relative (to the main checkout) path; absolute when outside it (--out elsewhere). */
function relPath(root, file) {
  const r = relative(root, file).split("\\").join("/");
  return r.startsWith("..") || isAbsolute(r) ? file.split("\\").join("/") : r;
}

function artifact(root, kind, file) {
  const buf = readFileSync(file);
  return {
    kind,
    path: relPath(root, file),
    sha256: createHash("sha256").update(buf).digest("hex"),
    bytes: statSync(file).size,
  };
}

/** @returns {Promise<{result:object, code:number}>} */
export async function drive(argv, { env = process.env, cwd = process.cwd() } = {}) {
  const { _, flags } = parseArgs(argv);
  const root = resolve(flags.root || cwd);
  const feature = _[0];
  const map = readFeatureMap(root);
  const config = readDriveConfig(root);
  const names = Object.keys(map.features);
  let project = "";
  try {
    project = JSON.parse(readFileSync(join(root, "maple.config.json"), "utf8")).project?.slug ?? "";
  } catch { /* no config */ }
  const app = flags.app || config.app || project || "app";
  const result = {
    app, ref: flags.ref || "adhoc", feature: feature ?? null, sha: "unknown", env: flags.env || config.env || "dev",
    url: null, capturedAt: new Date().toISOString(), driver: driverId(), verdict: "fail", summary: "", steps: [],
    artifacts: [], title: null, durationMs: 0,
  };
  if ("viewport" in flags) {
    const vp = parseViewport(flags.viewport);
    if (vp.error) {
      result.error = vp.error;
      result.summary = vp.error;
      return { result, code: 2 };
    }
    result.viewport = vp;
  } else result.viewport = null; // flag absent: the browser's own default size, unchanged
  const bad = (msg, code = 1) => {
    result.error = msg;
    result.summary = msg;
    return { result, code };
  };

  if (flags.list) return { result: { ...result, verdict: "pass", summary: names.join(", "), features: names }, code: 0 };
  if (!feature) return bad(`usage: drive <feature> (known: ${names.join(", ") || "none"})`, 2);
  if (!map.exists) return bad(`no ${MAP_PATH} in ${root}: create it (template: plugin/templates/feature-map.md) with a "## ${feature}" entry`);
  const f = map.features[feature];
  if (!f) {
    return bad(`feature "${feature}" is not in ${MAP_PATH}: add a "## ${feature}" entry (route, steps, expect). Known: ${names.join(", ") || "none"}`);
  }

  const base = resolveBaseUrl({ url: flags.url, config });
  const entry = f.route ? resolveTarget(base, f.route) : base;
  result.url = scrub(entry);
  result.sha = gitSha(root);
  const pw = loadPlaywright(root);
  if (!pw) return bad(`playwright is not installed in ${root}: add it as a devDependency (pnpm add -D playwright; npx playwright install chromium)`);

  // Proof lives in the MAIN checkout so it survives the worktree being reaped; sha stays the worktree's HEAD.
  const { home: proofRoot, inGit } = proofHome(root);
  const proofBase = flags.out ? resolve(root, flags.out) : join(proofRoot, ".maple", "proof");
  const dir = join(proofBase, safeRef(app), safeRef(result.ref), fsStamp(result.capturedAt));
  const t0 = Date.now();
  const secrets = []; // every filled value: scrubbed from all output
  const maskSel = [...f.mask];
  const logLines = [];
  let browser;
  try {
    if (!flags.cdp) {
      try {
        await fetch(base, { signal: AbortSignal.timeout(5000) });
      } catch {
        return bad(`app not reachable at ${base}: start the existing dev server (drive never starts one) or pass --url`);
      }
    }
    let page;
    if (flags.cdp) {
      browser = await pw.chromium.connectOverCDP(flags.cdp);
      const ctx = browser.contexts()[0] ?? (await browser.newContext());
      page = ctx.pages()[0] ?? (await ctx.newPage());
      if (result.viewport) await page.setViewportSize({ width: result.viewport.width, height: result.viewport.height });
    } else {
      browser = await pw.chromium.launch({ headless: !flags.headed });
      const ss = f.auth || config.storageState;
      const statePath = ss ? (isAbsolute(ss) ? ss : resolve(root, ss)) : undefined;
      const ctx = await browser.newContext({
        ...(statePath ? { storageState: statePath } : {}),
        ...(result.viewport ? { viewport: { width: result.viewport.width, height: result.viewport.height } } : {}),
      });
      page = await ctx.newPage();
    }
    page.setDefaultTimeout(config.timeoutMs ?? 10000);

    const record = (label, ok, note) => {
      const step = { label: scrub(label, secrets), ok, ...(note ? { note: scrub(note, secrets) } : {}) };
      result.steps.push(step);
      logLines.push(`${ok ? "ok  " : "FAIL"} ${step.label}${step.note ? ` - ${step.note}` : ""}`);
      return ok;
    };
    const attempt = async (label, fn, note) => {
      try {
        await fn();
        return record(label, true, note);
      } catch (e) {
        return record(label, false, String(e.message).split("\n")[0]);
      }
    };

    let ok = await attempt(`open ${scrub(entry)}`, () => page.goto(entry, { waitUntil: "load" }));
    for (const s of f.steps) {
      if (!ok) break;
      if (s.action === "fill") {
        const [sel, ...rest] = s.arg.split("=>");
        const { value, missing } = expandEnv(rest.join("=>").trim(), env);
        maskSel.push(sel.trim());
        if (missing.length) {
          ok = record(`fill: ${sel.trim()}`, false, `env var not set: ${missing.join(", ")} (use test-account values)`);
          continue;
        }
        secrets.push(value);
        ok = await attempt(`fill: ${sel.trim()}`, () => page.locator(sel.trim()).first().fill(value), "value hidden");
        continue;
      }
      ok = await attempt(`${s.action}: ${s.arg}`, async () => {
        if (s.action === "goto") return void (await page.goto(resolveTarget(base, s.arg)));
        if (s.action === "wait") {
          return /^\d+$/.test(s.arg) ? await page.waitForTimeout(Number(s.arg)) : await page.locator(s.arg).first().waitFor();
        }
        if (s.action === "press") return await page.keyboard.press(s.arg);
        if (s.action === "hover") return await page.locator(s.arg).first().hover();
        return await page.locator(s.arg).first().click();
      });
    }
    if (ok) {
      for (const e of f.expect) {
        const pass = await attempt(`expect ${e.kind}: ${e.arg}`, async () => {
          if (e.kind === "visible") await page.locator(e.arg).first().waitFor({ state: "visible" });
          else if (e.kind === "text") await page.getByText(e.arg).first().waitFor({ state: "visible" });
          else if (!page.url().includes(e.arg)) throw new Error("url does not contain the expected part");
        });
        ok = ok && pass;
      }
    }

    result.url = scrub(page.url(), secrets);
    result.title = scrub(await page.title(), secrets);
    mkdirSync(dir, { recursive: true });
    // Mask: password/email/tel inputs, every filled field, and the feature's mask: list.
    const mask = [page.locator(MASK_INPUTS), ...maskSel.map((s) => page.locator(s))];
    await page.screenshot({ path: join(dir, "proof.png"), fullPage: true, mask });
    // Snapshot: also blank the text/value of masked elements, then scrub emails, phones and tokens.
    const hidden = [...secrets];
    for (const s of maskSel) {
      try {
        hidden.push(...(await page.locator(s).evaluateAll((els) => els.map((x) => x.value || x.innerText || ""))));
      } catch { /* selector not on page */ }
    }
    const snap = scrub(await page.locator("body").ariaSnapshot(), hidden);
    writeFileSync(join(dir, "snapshot.yml"), snap + "\n");
    if (flags.snapshot) result.snapshot = snap;
    if (flags.screenshot) {
      mkdirSync(dirname(resolve(root, flags.screenshot)), { recursive: true });
      copyFileSync(join(dir, "proof.png"), resolve(root, flags.screenshot));
    }
    writeFileSync(join(dir, "steps.log"), scrub(logLines.join("\n"), secrets) + "\n");
    result.artifacts = [
      artifact(proofRoot, "png", join(dir, "proof.png")),
      artifact(proofRoot, "snapshot", join(dir, "snapshot.yml")),
      artifact(proofRoot, "log", join(dir, "steps.log")),
    ];
    result.verdict = ok ? "pass" : "fail";
    const failed = result.steps.find((s) => !s.ok);
    const what = f.check.length ? f.check.join("; ") : `${feature} opened and ${f.expect.length} expectation(s) checked`;
    result.summary = scrub(
      ok ? `${feature} PASS on ${result.env} @ ${result.sha.slice(0, 7)}: ${what}` : `${feature} FAIL: step "${failed?.label}" - ${failed?.note ?? ""}`,
      secrets,
    );
    if (!flags.out && inGit) ensureIgnored(proofRoot);
    result.proof = relPath(proofRoot, join(dir, "proof.json"));
    result.durationMs = Date.now() - t0;
    writeFileSync(join(dir, "proof.json"), JSON.stringify(result, null, 2) + "\n");
  } catch (e) {
    result.verdict = "fail";
    result.error = scrub(String(e.message).split("\n")[0], secrets);
    result.summary = result.error;
  } finally {
    await browser?.close().catch(() => {});
    result.durationMs = Date.now() - t0;
  }
  return { result, code: result.verdict === "pass" ? 0 : 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { result, code } = await drive(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  process.exit(code);
}
