/**
 * config.mjs — `predeploy` block of maple.config.json: defaults, validation,
 * and the canonical hash that binds a stamp to its configuration.
 *
 * Validation is where "no silent thresholds" is enforced for the CONFIG:
 * a check command that swallows its own failure (`|| true`, `--exit-zero`,
 * `--no-exit-code`, `--max-warnings=<n>` with n>0 ...) is rejected outright.
 * Exceptions live in the expiring allowlist (owner + expiry) or, for the few things that
 * can never be fixed, in the decision-backed exceptions file (D### + review age).
 */
import { canonicalJson, sha256, SEVERITIES } from "./lib.mjs";
import { PARSER_KINDS } from "./parsers.mjs";
import { PRESET_NAMES } from "./catalog.mjs";
import { IMAGE_DEBT_DEFAULT_PATH, IMAGE_DEBT_MAX_DAYS_DEFAULT } from "./imagedebt.mjs";
import { MIN_FREE_GB_DEFAULT, RUNS_DEFAULTS } from "./runs.mjs";
import { validateExposure } from "./exposure-config.mjs";
import { validateFastLane } from "./fastlane-rules.mjs";

export const DEFAULTS = {
  enabled: true,
  allowlist: "predeploy-allowlist.json",
  allowlistMaxDays: 90,
  decisions: "predeploy-decisions.json",
  decisionsMaxAgeDays: 180,
  stampTtlHours: 72,
  minSeverity: "info",
  concurrency: 4,
  docker: { enabled: true },
  emergency: { enabled: false, maxMinutes: 60 },
};

const SWALLOWERS = [
  [/\|\|\s*(true|:|exit\s+0|echo\b)/, "swallows failure with `|| true/:/echo`"],
  [/;\s*(true|exit\s+0)\s*$/, "ends in `; true` / `; exit 0`"],
  [/--exit-zero\b|--no-exit-code\b|--soft-fail\b|--no-fail\b|--exit-code[= ]0\b|continue-on-error/, "disables the tool's failing exit code"],
  [/--max-warnings[= ]([1-9]\d*)/, "allows warnings (--max-warnings must be 0)"],
  [/--audit-level[= ](moderate|high|critical)/, "raises the audit floor (all severities must count)"],
  [/--severity[= ](high|critical)/i, "raises the severity floor"],
];

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.trim().length > 0;

export function normalize(cfg) {
  const p = cfg?.predeploy;
  if (!isObj(p)) return null;
  return {
    ...DEFAULTS,
    ...p,
    docker: { ...DEFAULTS.docker, ...(p.docker || {}) },
    imageDebt: isObj(p.imageDebt) ? { file: IMAGE_DEBT_DEFAULT_PATH, maxDays: IMAGE_DEBT_MAX_DAYS_DEFAULT, ownImages: [], ...p.imageDebt } : undefined,
    emergency: { ...DEFAULTS.emergency, ...(p.emergency || {}) },
    runs: { ...RUNS_DEFAULTS, ...(isObj(p.runs) ? p.runs : {}) },
    minFreeGB: p.minFreeGB ?? MIN_FREE_GB_DEFAULT,
    checks: p.checks || [],
    deployGuard: { enabled: true, patterns: [], ...(p.deployGuard || {}) },
  };
}

/** Hash of everything about the gate that a stamp must be bound to. */
export function configHash(pd) {
  // `runs` and `minFreeGB` only govern disk hygiene of the run workspaces; they change nothing a stamp certifies, so
  // retuning them must not invalidate stamps.
  // `fastLane` decides WHEN the full run happens relative to a deploy, never what a stamp certifies: same rule.
  // A deployGuard pattern's `target` only names which fast-lane target a deploy is (the pattern matches the same commands), so it is not hashed.
  const { runs: _runs, minFreeGB: _minFreeGB, fastLane: _fastLane, ...certified } = pd;
  // A check's `phase` only orders the run (blockers first); it changes nothing a stamp certifies.
  if (Array.isArray(certified.checks)) certified.checks = certified.checks.map((c) => { if (!c || typeof c !== "object" || !("phase" in c)) return c; const { phase: _phase, ...rest } = c; return rest; });
  if (Array.isArray(certified.deployGuard?.patterns)) {
    certified.deployGuard = { ...certified.deployGuard, patterns: certified.deployGuard.patterns.map(({ target: _t, ...pt }) => pt) };
  }
  return sha256(canonicalJson(certified));
}

export function validatePredeploy(cfg) {
  const e = [];
  const p = cfg?.predeploy;
  if (p === undefined) return e;
  if (!isObj(p)) return ["predeploy: must be an object"];
  const known = ["enabled", "policyRef", "allowlist", "allowlistMaxDays", "decisions", "decisionsMaxAgeDays", "stampTtlHours", "minSeverity", "concurrency", "allowlistUnused", "docker", "checks", "remote", "deployGuard", "emergency", "liveScan", "imageDebt", "runs", "minFreeGB", "exposure", "fastLane"];
  for (const k of Object.keys(p)) if (!known.includes(k)) e.push(`predeploy.${k}: unknown key`);
  if (p.enabled !== undefined && typeof p.enabled !== "boolean") e.push("predeploy.enabled: must be a boolean");
  if (p.policyRef !== undefined && !isStr(p.policyRef)) e.push("predeploy.policyRef: must be a non-empty string (e.g. a decision id)");
  if (p.allowlist !== undefined && !isStr(p.allowlist)) e.push("predeploy.allowlist: must be a repo-relative path string");
  if (p.decisions !== undefined && !isStr(p.decisions)) e.push("predeploy.decisions: must be a repo-relative path string (decision-backed exceptions file)");
  if (p.decisionsMaxAgeDays !== undefined && !(Number.isInteger(p.decisionsMaxAgeDays) && p.decisionsMaxAgeDays >= 1 && p.decisionsMaxAgeDays <= 365)) e.push("predeploy.decisionsMaxAgeDays: integer 1..365 (permanent exceptions must be re-reviewed at least yearly; default 180)");
  if (isStr(p.decisions) && p.decisions === (p.allowlist ?? DEFAULTS.allowlist)) e.push("predeploy.decisions: must differ from predeploy.allowlist");
  for (const k of ["allowlistMaxDays", "stampTtlHours", "concurrency"]) if (p[k] !== undefined && !(Number.isInteger(p[k]) && p[k] >= 1)) e.push(`predeploy.${k}: must be a positive integer`);
  if (p.allowlistUnused !== undefined && !["fail", "warn"].includes(p.allowlistUnused)) e.push("predeploy.allowlistUnused: fail | warn (default fail; warn only while a baseline allowlist is being burned down)");
  if (p.minSeverity !== undefined && !SEVERITIES.includes(p.minSeverity)) e.push(`predeploy.minSeverity: one of ${SEVERITIES.join("|")}`);

  if (p.minFreeGB !== undefined && !(typeof p.minFreeGB === "number" && p.minFreeGB >= 1 && p.minFreeGB <= 1000)) e.push("predeploy.minFreeGB: number 1..1000 (free GB the repo drive must have before a gate or live scan starts; default 20)");
  const rn = p.runs;
  if (rn !== undefined) {
    if (!isObj(rn)) e.push("predeploy.runs: must be an object { keep?, maxGB? }");
    else {
      for (const k of Object.keys(rn)) if (!["keep", "maxGB"].includes(k)) e.push(`predeploy.runs.${k}: unknown key`);
      if (rn.keep !== undefined && !(Number.isInteger(rn.keep) && rn.keep >= 0 && rn.keep <= 100)) e.push("predeploy.runs.keep: integer 0..100 (finished run workspaces kept under runs/; default 5)");
      if (rn.maxGB !== undefined && !(typeof rn.maxGB === "number" && rn.maxGB > 0 && rn.maxGB <= 1000)) e.push("predeploy.runs.maxGB: number > 0 and <= 1000 (cap on runs/ in GB; default 10)");
    }
  }

  e.push(...validateExposure(p));
  e.push(...validateFastLane(p));

  const idb = p.imageDebt;
  if (idb !== undefined) {
    if (!isObj(idb)) e.push("predeploy.imageDebt: must be an object { ownImages: [...], file?, maxDays? }");
    else {
      for (const k of Object.keys(idb)) if (!["file", "ownImages", "maxDays"].includes(k)) e.push(`predeploy.imageDebt.${k}: unknown key`);
      if (!Array.isArray(idb.ownImages) || !idb.ownImages.every(isStr)) e.push("predeploy.imageDebt.ownImages: required array of the trivy-image names of OUR images (they can never be listed as debt)");
      if (idb.file !== undefined && !isStr(idb.file)) e.push("predeploy.imageDebt.file: must be a repo-relative path string");
      const f = isStr(idb.file) ? idb.file : IMAGE_DEBT_DEFAULT_PATH;
      if (f === (p.allowlist ?? DEFAULTS.allowlist) || f === (p.decisions ?? DEFAULTS.decisions)) e.push("predeploy.imageDebt.file: must differ from the allowlist and decisions files");
      if (idb.maxDays !== undefined && !(Number.isInteger(idb.maxDays) && idb.maxDays >= 1 && idb.maxDays <= 90)) e.push("predeploy.imageDebt.maxDays: integer 1..90 (max days from `baselined` to `due`; default 30)");
      if (!(p.checks || []).some((c) => c?.preset === "trivy-image")) e.push("predeploy.imageDebt: needs a trivy-image check (it is the pin list the debt is checked against)");
    }
  }

  const checks = p.checks;
  if (!Array.isArray(checks) || checks.length === 0) e.push("predeploy.checks: required non-empty array");
  else {
    const ids = new Set();
    checks.forEach((c, i) => {
      const at = `predeploy.checks[${i}]`;
      if (!isObj(c)) return e.push(`${at}: must be an object`);
      if (!isStr(c.id) || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) e.push(`${at}.id: kebab-case id required`);
      else if (ids.has(c.id)) e.push(`${at}.id: duplicate "${c.id}"`);
      else ids.add(c.id);
      const kinds = ["command", "preset", "github"].filter((k) => c[k] !== undefined);
      if (kinds.length !== 1) e.push(`${at}: exactly one of command | preset | github required (got ${kinds.join(",") || "none"})`);
      const allowed = ["id", "description", "command", "preset", "github", "options", "parse", "reports", "cwd", "env", "timeoutSec", "minSeverity", "tools", "why", "credentials", "countPattern", "phase"];
      for (const k of Object.keys(c)) if (!allowed.includes(k)) e.push(`${at}.${k}: unknown key`);
      if (c.preset !== undefined && !PRESET_NAMES.includes(c.preset)) e.push(`${at}.preset: unknown "${c.preset}" (known: ${PRESET_NAMES.join(", ")})`);
      if (c.command !== undefined) {
        if (!isStr(c.command)) e.push(`${at}.command: non-empty string`);
        else for (const [re, why] of SWALLOWERS) if (re.test(c.command)) e.push(`${at}.command: ${why} — silent thresholds are not allowed; use the allowlist`);
      }
      if (c.github !== undefined) {
        if (!/^[\w.-]+\.ya?ml$/.test(String(c.github))) e.push(`${at}.github: workflow file name (e.g. predeploy-remote.yml)`);
        if (!isStr(c.why) || c.why.trim().length < 20) e.push(`${at}.why: a github check must justify why it cannot run locally (>= 20 chars) — CI minutes are for remote-only work`);
      }
      if (c.parse !== undefined && !PARSER_KINDS.includes(c.parse)) e.push(`${at}.parse: one of ${PARSER_KINDS.join("|")}`);
      if (c.reports !== undefined && !(Array.isArray(c.reports) && c.reports.every(isStr))) e.push(`${at}.reports: array of file names under $PREDEPLOY_OUT`);
      if (c.minSeverity !== undefined && !SEVERITIES.includes(c.minSeverity)) e.push(`${at}.minSeverity: one of ${SEVERITIES.join("|")}`);
      if (c.countPattern !== undefined) { try { new RegExp(c.countPattern); } catch (x) { e.push(`${at}.countPattern: ${x.message}`); } }
      if (c.phase !== undefined && !["blockers", "main"].includes(c.phase)) e.push(`${at}.phase: blockers | main (blockers = runs first and stops the run on a blocking finding; only for cheap checks)`);
      if (c.phase === "blockers" && (c.preset === "trivy-image" || c.github !== undefined)) e.push(`${at}.phase: a ${c.preset ? "trivy-image" : "github"} check cannot be a blockers-phase check (its verdict needs the whole run: image debt / the remote leg)`);
      if (c.timeoutSec !== undefined && !(Number.isInteger(c.timeoutSec) && c.timeoutSec >= 1)) e.push(`${at}.timeoutSec: positive integer`);
      if (c.env !== undefined && !(isObj(c.env) && Object.values(c.env).every((v) => typeof v === "string"))) e.push(`${at}.env: object of strings`);
      if (c.tools !== undefined && !(Array.isArray(c.tools) && c.tools.every(isStr))) e.push(`${at}.tools: array of tool names`);
    });
    if (checks.some((c) => c?.github !== undefined)) {
      const r = p.remote;
      if (!isObj(r) || !isStr(r.workflow)) e.push("predeploy.remote.workflow: required when any check uses `github`");
    }
  }

  const r = p.remote;
  if (r !== undefined) {
    if (!isObj(r)) e.push("predeploy.remote: must be an object");
    else {
      for (const k of Object.keys(r)) if (!["workflow", "ref", "timeoutMin", "pollSec", "tagPrefix"].includes(k)) e.push(`predeploy.remote.${k}: unknown key`);
      if (r.workflow !== undefined && !isStr(r.workflow)) e.push("predeploy.remote.workflow: string");
    }
  }

  const g = p.deployGuard;
  if (g !== undefined) {
    if (!isObj(g)) e.push("predeploy.deployGuard: must be an object");
    else {
      for (const k of Object.keys(g)) if (!["enabled", "patterns", "prodPushIsDeploy"].includes(k)) e.push(`predeploy.deployGuard.${k}: unknown key`);
      if (g.prodPushIsDeploy !== undefined && typeof g.prodPushIsDeploy !== "boolean") e.push("predeploy.deployGuard.prodPushIsDeploy: must be a boolean");
      if (g.enabled === false) e.push("predeploy.deployGuard.enabled: false is not allowed — the gate is enforced, not advisory");
      if (g.patterns !== undefined && !(Array.isArray(g.patterns) && g.patterns.length > 0)) e.push("predeploy.deployGuard.patterns: an explicitly empty list is an error — built-in baseline patterns always apply (wrangler/supabase/terraform/vercel); omit the key, or list ADDITIONAL { id, regex } patterns");
      (g.patterns || []).forEach((pt, i) => {
        const at = `predeploy.deployGuard.patterns[${i}]`;
        if (!isObj(pt) || !isStr(pt.id) || !isStr(pt.regex)) return e.push(`${at}: { id, regex } required`);
        try { new RegExp(pt.regex, "i"); } catch (x) { e.push(`${at}.regex: ${x.message}`); }
        if (pt.target !== undefined && !(isStr(pt.target) && /^[a-z][a-z0-9-]*$/.test(pt.target))) e.push(`${at}.target: lowercase name (letters, digits, hyphens) of the deploy target this pattern deploys to; an unlabeled pattern counts as "production"`);
      });
    }
  }

  const em = p.emergency;
  if (em !== undefined) {
    if (!isObj(em)) e.push("predeploy.emergency: must be an object");
    else {
      for (const k of Object.keys(em)) if (!["enabled", "maxMinutes"].includes(k)) e.push(`predeploy.emergency.${k}: unknown key`);
      if (em.enabled !== undefined && typeof em.enabled !== "boolean") e.push("predeploy.emergency.enabled: boolean");
      if (em.maxMinutes !== undefined && !(Number.isInteger(em.maxMinutes) && em.maxMinutes >= 1 && em.maxMinutes <= 240)) e.push("predeploy.emergency.maxMinutes: 1..240");
    }
  }

  const ls = p.liveScan;
  if (ls !== undefined) {
    if (!isObj(ls)) e.push("predeploy.liveScan: must be an object");
    else {
      const lk = ["enabled", "image", "targets", "callOriginationExcludes", "noCallOriginationRoutes", "extraExcludes", "guards", "requireAfterDeploy", "maxDurationMin", "threads", "userAgent", "minSeverity", "schedule"];
      for (const k of Object.keys(ls)) if (!lk.includes(k)) e.push(`predeploy.liveScan.${k}: unknown key`);
      if (ls.schedule !== undefined) e.push(...validateSchedule(ls.schedule, "predeploy.liveScan.schedule"));
      if (ls.enabled !== false) {
        if (!Array.isArray(ls.targets) || !ls.targets.length) e.push("predeploy.liveScan.targets: required non-empty array");
        else {
          const tids = new Set();
          ls.targets.forEach((t, i) => {
            const at = `predeploy.liveScan.targets[${i}]`;
            if (!isObj(t)) return e.push(`${at}: object`);
            for (const k of Object.keys(t)) if (!["id", "url", "openapi", "excludeRegexes", "headers", "schedule", "readyPath"].includes(k)) e.push(`${at}.${k}: unknown key`);
            if (!isStr(t.id) || !/^[a-z0-9][a-z0-9-]*$/.test(t.id)) e.push(`${at}.id: kebab-case`); else if (tids.has(t.id)) e.push(`${at}.id: duplicate`); else tids.add(t.id);
            if (!/^https?:\/\/[^\s/]+/.test(String(t.url))) e.push(`${at}.url: http(s) URL`);
            if (t.readyPath !== undefined && !(isStr(t.readyPath) && /^\/[^\s?#]*$/.test(t.readyPath))) e.push(`${at}.readyPath: a path starting with "/" (no scheme, query or fragment), e.g. "/readyz"`);
            if (t.schedule !== undefined) e.push(...validateSchedule(t.schedule, `${at}.schedule`));
            for (const rx of t.excludeRegexes || []) try { new RegExp(rx); } catch (x) { e.push(`${at}.excludeRegexes: ${x.message}`); }
            (t.headers || []).forEach((h, j) => {
              if (!isObj(h) || !isStr(h.name) || !isStr(h.credentialRef) || Object.keys(h).length !== 2) e.push(`${at}.headers[${j}]: only { name, credentialRef } — secrets are never inlined`);
              else if (/customer|tenant-?user|agent-?login|prod-?user|password/i.test(h.credentialRef)) e.push(`${at}.headers[${j}].credentialRef: "${h.credentialRef}" looks like a real customer credential — the live scan may only use scan/service tokens`);
            });
          });
        }
        const co = ls.callOriginationExcludes;
        if (!Array.isArray(co)) e.push("predeploy.liveScan.callOriginationExcludes: required array of URL-path regexes that can place PSTN calls");
        else if (!co.length && ls.noCallOriginationRoutes !== true) e.push("predeploy.liveScan.callOriginationExcludes: empty — list the routes that originate calls, or set noCallOriginationRoutes: true to state there are none");
        else for (const rx of co) try { new RegExp(rx); } catch (x) { e.push(`predeploy.liveScan.callOriginationExcludes: ${x.message}`); }
        const gd = ls.guards;
        if (!isObj(gd) || gd.noRealCustomerCredentials !== true || gd.noPstnCalls !== true) e.push("predeploy.liveScan.guards: { noRealCustomerCredentials: true, noPstnCalls: true } must be stated — they are the only two limits on the active scan");
      }
    }
  }
  return e;
}

/** A declared uptime window (informational: only adds a note to a target-down result). */
function validateSchedule(sch, at) {
  const e = [];
  if (!isObj(sch)) return [`${at}: object { days?, from, to, tz? }`];
  for (const k of Object.keys(sch)) if (!["days", "from", "to", "tz"].includes(k)) e.push(`${at}.${k}: unknown key`);
  const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  if (sch.days !== undefined && (!Array.isArray(sch.days) || !sch.days.length || sch.days.some((d) => !days.includes(String(d).toLowerCase().slice(0, 3))))) e.push(`${at}.days: array of sun..sat`);
  for (const k of ["from", "to"]) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(sch[k]))) e.push(`${at}.${k}: "HH:MM" 24h`);
  if (sch.tz !== undefined) try { new Intl.DateTimeFormat("en-US", { timeZone: sch.tz }); } catch { e.push(`${at}.tz: unknown IANA time zone`); }
  return e;
}
