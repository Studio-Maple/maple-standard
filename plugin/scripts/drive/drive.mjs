#!/usr/bin/env node
/**
 * drive.mjs - reusable per-app driver (D099, #T20).
 *   drive <feature> [--root <dir>] [--url <base>] [--cdp <endpoint>] [--snapshot]
 *                   [--screenshot <path>] [--out <dir>] [--headed] [--list]
 * Opens the RUNNING app (never starts a server), runs the feature's steps from docs/feature-map.md,
 * saves proof.png + snapshot.yml, prints one JSON result, exits 1 on fail. Doc: docs/drive.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  expandEnv, loadPlaywright, readDriveConfig, readFeatureMap, resolveBaseUrl, resolveTarget, slug, MAP_PATH,
} from "./lib.mjs";

function parseArgs(argv) {
  const o = { _: [], flags: {} };
  const withValue = new Set(["root", "url", "cdp", "screenshot", "out"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      o.flags[k] = withValue.has(k) ? argv[++i] : true;
    } else o._.push(a);
  }
  return o;
}

function fail(result, msg, code = 1) {
  result.ok = false;
  result.error = msg;
  return { result, code };
}

/** @returns {Promise<{result:object, code:number}>} */
export async function drive(argv, { env = process.env, cwd = process.cwd() } = {}) {
  const { _, flags } = parseArgs(argv);
  const root = resolve(flags.root || cwd);
  const feature = _[0];
  const map = readFeatureMap(root);
  const config = readDriveConfig(root);
  const names = Object.keys(map.features);
  const result = { feature: feature ?? null, url: null, ok: false, steps: [], checks: [], proof: {}, title: null, durationMs: 0 };

  if (flags.list) return { result: { ...result, ok: true, features: names }, code: 0 };
  if (!feature) return fail(result, `usage: drive <feature> (known: ${names.join(", ") || "none"})`, 2);
  if (!map.exists) return fail(result, `no ${MAP_PATH} in ${root}: create it (template: plugin/templates/feature-map.md) with a "## ${feature}" entry`);
  const f = map.features[feature];
  if (!f) {
    return fail(result, `feature "${feature}" is not in ${MAP_PATH}: add a "## ${feature}" entry (route, steps, expect). Known: ${names.join(", ") || "none"}`);
  }

  const base = resolveBaseUrl({ url: flags.url, config });
  const entry = f.route ? resolveTarget(base, f.route) : base;
  result.url = entry;
  const pw = loadPlaywright(root);
  if (!pw) return fail(result, `playwright is not installed in ${root}: add it as a devDependency (pnpm add -D playwright; npx playwright install chromium)`);

  const out = flags.out ? resolve(root, flags.out) : join(root, ".maple", "drive", slug(feature));
  const shot = flags.screenshot ? resolve(root, flags.screenshot) : join(out, "proof.png");
  const snapPath = join(out, "snapshot.yml");
  const t0 = Date.now();
  let browser;
  try {
    if (!flags.cdp) {
      try {
        await fetch(base, { signal: AbortSignal.timeout(5000) });
      } catch {
        return fail(result, `app not reachable at ${base}: start the existing dev server (drive never starts one) or pass --url`);
      }
    }
    let page;
    if (flags.cdp) {
      browser = await pw.chromium.connectOverCDP(flags.cdp);
      const ctx = browser.contexts()[0] ?? (await browser.newContext());
      page = ctx.pages()[0] ?? (await ctx.newPage());
    } else {
      browser = await pw.chromium.launch({ headless: !flags.headed });
      const ss = f.auth || config.storageState;
      const statePath = ss ? (isAbsolute(ss) ? ss : resolve(root, ss)) : undefined;
      const ctx = await browser.newContext(statePath ? { storageState: statePath } : {});
      page = await ctx.newPage();
    }
    page.setDefaultTimeout(config.timeoutMs ?? 10000);

    const run = async (label, fn) => {
      try {
        await fn();
        result.steps.push({ step: label, ok: true });
        return true;
      } catch (e) {
        result.steps.push({ step: label, ok: false, error: String(e.message).split("\n")[0] });
        return false;
      }
    };
    let ok = await run(`goto ${entry}`, async () => {
      await page.goto(entry, { waitUntil: "load" });
    });
    for (const s of f.steps) {
      if (!ok) break;
      const label = `${s.action}: ${s.arg}`;
      ok = await run(label, async () => {
        if (s.action === "goto") return void (await page.goto(resolveTarget(base, s.arg)));
        if (s.action === "wait") {
          return /^\d+$/.test(s.arg) ? await page.waitForTimeout(Number(s.arg)) : await page.locator(s.arg).first().waitFor();
        }
        if (s.action === "fill") {
          const [sel, ...rest] = s.arg.split("=>");
          const { value, missing } = expandEnv(rest.join("=>").trim(), env);
          if (missing.length) throw new Error(`env var not set: ${missing.join(", ")} (use test-account values)`);
          return await page.locator(sel.trim()).first().fill(value);
        }
        if (s.action === "press") return await page.keyboard.press(s.arg);
        if (s.action === "hover") return await page.locator(s.arg).first().hover();
        return await page.locator(s.arg).first().click();
      });
    }
    if (ok) {
      for (const e of f.expect) {
        const label = `${e.kind}: ${e.arg}`;
        const pass = await (async () => {
          try {
            if (e.kind === "visible") await page.locator(e.arg).first().waitFor({ state: "visible" });
            else if (e.kind === "text") await page.getByText(e.arg).first().waitFor({ state: "visible" });
            else if (!page.url().includes(e.arg)) throw new Error(`url is ${page.url()}`);
            result.checks.push({ check: label, ok: true });
            return true;
          } catch (err) {
            result.checks.push({ check: label, ok: false, error: String(err.message).split("\n")[0] });
            return false;
          }
        })();
        ok = ok && pass;
      }
    }
    if (f.check.length) result.review = f.check;

    result.url = page.url();
    result.title = await page.title();
    mkdirSync(dirname(shot), { recursive: true });
    mkdirSync(out, { recursive: true });
    await page.screenshot({ path: shot, fullPage: true });
    result.proof.screenshot = shot;
    const snap = await page.locator("body").ariaSnapshot();
    writeFileSync(snapPath, snap + "\n");
    result.proof.snapshot = snapPath;
    if (flags.snapshot) result.snapshot = snap;
    result.ok = ok;
    if (!ok) result.error = "a step or expectation failed (see steps/checks)";
  } catch (e) {
    result.ok = false;
    result.error = String(e.message).split("\n")[0];
  } finally {
    await browser?.close().catch(() => {});
    result.durationMs = Date.now() - t0;
  }
  return { result, code: result.ok ? 0 : 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { result, code } = await drive(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  process.exit(code);
}
