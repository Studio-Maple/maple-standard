/**
 * drive/lib.mjs - pure helpers for the per-app driver (D099, #T20): feature-map parsing,
 * base-URL resolution, ${ENV} expansion, Playwright lookup. No browser work here.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

export const DEFAULT_URL = "http://localhost:3000";
export const MAP_PATH = "docs/feature-map.md";

const STEP_ACTIONS = new Set(["goto", "click", "fill", "press", "hover", "wait"]);
const EXPECT_KINDS = new Set(["visible", "text", "url"]);

/** Split "key: value" at the first colon. */
function kv(s) {
  const i = s.indexOf(":");
  return i < 0 ? [s.trim(), ""] : [s.slice(0, i).trim().toLowerCase(), s.slice(i + 1).trim()];
}

/**
 * Parse docs/feature-map.md. One `## <feature>` heading per feature; bullets under it:
 *   route / auth / check: scalar      steps / expect: nested `kind: arg` bullets
 * Prose and unknown scalar keys are ignored. Errors collect in `errors` (never thrown).
 * @returns {{features: Record<string, {route:string, auth:string, check:string[], mask:string[], steps:{action:string,arg:string}[], expect:{kind:string,arg:string}[]}>, errors:string[]}}
 */
export function parseFeatureMap(text) {
  const features = {};
  const errors = [];
  let cur = null;
  let list = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(raw);
    if (h) {
      const name = h[1].trim();
      cur = features[name] = { route: "", auth: "", check: [], steps: [], expect: [], mask: [] };
      list = null;
      continue;
    }
    if (!cur) continue;
    const m = /^(\s*)[-*]\s+(.*)$/.exec(raw);
    if (!m) continue;
    const nested = m[1].length >= 2;
    const [key, val] = kv(m[2]);
    if (!nested) {
      list = null;
      if (key === "route") cur.route = val;
      else if (key === "auth") cur.auth = val;
      else if (key === "check") cur.check.push(val);
      else if (key === "steps" || key === "expect" || key === "mask") list = key;
      continue;
    }
    if (list === "mask") {
      cur.mask.push(m[2].trim());
    } else if (list === "steps") {
      if (STEP_ACTIONS.has(key)) cur.steps.push({ action: key, arg: val });
      else errors.push(`unknown step "${key}"`);
    } else if (list === "expect") {
      if (EXPECT_KINDS.has(key)) cur.expect.push({ kind: key, arg: val });
      else errors.push(`unknown expect "${key}"`);
    }
  }
  for (const [n, f] of Object.entries(features)) {
    if (!f.route && !f.steps.some((s) => s.action === "goto")) errors.push(`feature "${n}" has no route`);
  }
  return { features, errors };
}

export function readFeatureMap(root) {
  const p = join(root, MAP_PATH);
  if (!existsSync(p)) return { path: p, exists: false, features: {}, errors: [] };
  return { path: p, exists: true, ...parseFeatureMap(readFileSync(p, "utf8")) };
}

/** maple.config.json `drive` block ({} when absent or unreadable). */
export function readDriveConfig(root) {
  try {
    return JSON.parse(readFileSync(join(root, "maple.config.json"), "utf8")).drive ?? {};
  } catch {
    return {};
  }
}

/** --url, then config drive.url, then the default dev port. */
export function resolveBaseUrl({ url, config }) {
  return String(url || config?.url || DEFAULT_URL).replace(/\/+$/, "");
}

export function resolveTarget(base, route) {
  if (/^https?:\/\//i.test(route)) return route;
  return base + (route.startsWith("/") ? route : `/${route}`);
}

/** Expand ${NAME} from env; a missing variable is reported, never silently blank. */
export function expandEnv(s, env = process.env) {
  const missing = [];
  const out = String(s).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n) => {
    if (env[n] === undefined) {
      missing.push(n);
      return "";
    }
    return env[n];
  });
  return { value: out, missing };
}

/** Safe folder name for a feature. */
export function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "feature";
}

/** Load Playwright from the app's own project; null when not installed there. */
export function loadPlaywright(root) {
  const req = createRequire(join(resolve(root), "package.json"));
  for (const name of ["playwright", "playwright-core", "@playwright/test"]) {
    try {
      const m = req(name);
      if (m?.chromium) return m;
    } catch {
      /* try next */
    }
  }
  return null;
}

const SCRUBBERS = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?/g, "[token]"],
  [/\b(?:sk|pk|rk|ghp|gho|xox[bap]|AKIA)[-_A-Za-z0-9]{12,}/g, "[token]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/\b[A-Za-z0-9_-]{32,}\b/g, "[token]"],
  [/(?<![\w.])\+?\d[\d\s().-]{7,}\d(?![\w])/g, "[phone]"],
];

/** Scrub emails, phone numbers, token-like strings and the literal secret values from text. */
export function scrub(text, secrets = []) {
  let out = String(text ?? "");
  for (const v of [...secrets].filter((x) => x && String(x).length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.split(String(v)).join("[masked]");
  }
  for (const [re, to] of SCRUBBERS) out = out.replace(re, to);
  return out;
}

/** Path-safe ref: "#T20" -> "T20", release ids kept. */
export function safeRef(ref) {
  return String(ref || "adhoc").replace(/^#/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "adhoc";
}

/** --viewport presets; desktop is Playwright's default size, so it matches a run without the flag. */
export const VIEWPORT_PRESETS = {
  mobile: { width: 375, height: 812 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1280, height: 720 },
};
export const VIEWPORT_MIN = 200;
export const VIEWPORT_MAX = 4096;

/**
 * Parse a --viewport value: a preset name or WxH (integers, each VIEWPORT_MIN..VIEWPORT_MAX).
 * @returns {{name:string,width:number,height:number}|{error:string}}
 */
export function parseViewport(value) {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (Object.hasOwn(VIEWPORT_PRESETS, v)) return { name: v, ...VIEWPORT_PRESETS[v] };
  const usage = `--viewport must be mobile, tablet, desktop or WxH (integers ${VIEWPORT_MIN}-${VIEWPORT_MAX}, e.g. 390x844), got "${value ?? ""}"`;
  const m = /^(\d+)x(\d+)$/.exec(v);
  if (!m) return { error: usage };
  const width = Number(m[1]);
  const height = Number(m[2]);
  if ([width, height].some((n) => n < VIEWPORT_MIN || n > VIEWPORT_MAX)) return { error: usage };
  return { name: `${width}x${height}`, width, height };
}

/** Filesystem-safe ISO timestamp: 2026-12-09T10-11-12-345Z. */
export function fsStamp(iso) {
  return iso.replace(/[:.]/g, "-");
}
