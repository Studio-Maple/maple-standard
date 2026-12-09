#!/usr/bin/env node
/**
 * validate-config.mjs (plugin-bundled, docs/tasks.md #T11) — hand-rolled
 * validator for `maple.config.json` against the canonical shape documented
 * in `plugin/schema/maple.config.schema.json` (itself a mirror of
 * docs/standard-architecture.md's `maple.config.json` schema, plus the
 * plugin's own operational extensions — see plugin/README.md "Schema
 * reconciliation"). No JSON-Schema library dependency (none of this repo's
 * scripts take on new deps) — this hand-checks required fields, types, the
 * `errorTracker.provider` enum, and path-shaped strings, mirroring the
 * schema file closely enough that the two stay in sync by inspection.
 *
 * Every command/hook that reads `maple.config.json` and hits something it
 * can't make sense of should point the user at this script rather than
 * guessing — see plugin/README.md and each command's "Config" section.
 *
 * CLI:
 *   node validate-config.mjs [path/to/maple.config.json]
 *     default path: <project root>/maple.config.json
 *     project root: $CLAUDE_PROJECT_DIR or cwd
 *   exit 0 + "OK" on a clean config (or a config file that doesn't exist —
 *     nothing to validate, every command's own defaults apply)
 *   exit 1 + one message per problem, to stderr, on a malformed config
 *
 * Importable: `import { validateConfig } from "./validate-config.mjs"` —
 * takes a parsed config object, returns a string[] of problems (empty =
 * valid). Used by /adopt-standard to validate a draft before writing it.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { validatePredeploy } from "./predeploy/config.mjs";
import { validateGate } from "./gate/heavy-carry-rules.mjs";

const ERROR_TRACKER_PROVIDERS = ["sentry", "maplelens"];
const LOOP_NAMES = ["sweep-errors", "burn-backlog", "sweep-quality", "detect-drift"];

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}
// MJ-4 / re-review M3: several path-shaped config values (worktrees.root,
// chief among them) eventually reach a shell — historically via an unsafe
// `eval` in maple-reap.sh's do_or_echo (removed, see maple-reap.sh), but a
// validator that only checked "non-empty, no control bytes" would still
// wave through a value crafted to break quoting or inject shell
// metacharacters into *some* future/third-party consumer. Reject the
// classic shell-dangerous characters outright.
//
// M3: the original set here (['"`$;&|<>\n\r]) false-rejected real Windows
// paths — `C:\work\O'Brien\wt` (apostrophe in a surname), `C:\R&D\wt`
// (ampersand), `\\fileserver\c$\wt` / `D:\Recovery$\wt` (dollar sign, both
// a UNC admin share and a perfectly normal drive label) — blocking
// /adopt-standard step 2 for real users. `'`, `&`, and `$` are dropped from
// the blocked set for that reason. `"`, backtick, `;`, `|`, `<`, `>`,
// newline, and CR stay blocked — the previous review's injection payload
// (`../wt'; touch /tmp/OWNED; :'`) is STILL rejected purely on the `;`
// characters it contains, independent of whether `'` is blocked. Note that
// the sites that actually `eval`/`bash -c` a config STRING (maple-land.sh's
// GATE_CMD, maple-start.sh's freshDepsCommand, maple-preview.sh's preview
// command) are COMMAND strings, not paths — they're meant to contain shell
// syntax and are unvalidated by design; this check exists for PATH-shaped
// values only.
const SHELL_METACHARS = /["`;|<>\n\r]/;

/** "path-shaped": a non-empty string, no NUL/control bytes, no quote/shell-metacharacters. Doesn't require the path to exist. */
function isPathShaped(v) {
  if (!isNonEmptyString(v)) return false;
  for (let i = 0; i < v.length; i++) {
    if (v.charCodeAt(i) < 0x20) return false;
  }
  if (SHELL_METACHARS.test(v)) return false;
  return true;
}
function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}
function isPathArray(v) {
  return Array.isArray(v) && v.every((x) => isPathShaped(x));
}
function isInt(v) {
  return typeof v === "number" && Number.isInteger(v);
}
function isIntMin(v, min) {
  return isInt(v) && v >= min;
}
function isBool(v) {
  return typeof v === "boolean";
}
function isNullableString(v) {
  return v === null || typeof v === "string";
}

/** ci.stack (D071): the isolated heavy-tier Supabase stack. portBase is required - it is what enables it. */
function validateCiStack(stack, errors) {
  if (stack === undefined) return;
  if (!isPlainObject(stack)) { errors.push("ci.stack: must be an object"); return; }
  checkNoExtraKeys(stack, ["projectId", "portBase", "exclude"], "ci.stack", errors);
  if (!isIntMin(stack.portBase, 1024) || stack.portBase > 65526) errors.push("ci.stack.portBase: required integer 1024-65526 (the block portBase..portBase+9)");
  if (stack.projectId !== undefined && !(typeof stack.projectId === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(stack.projectId))) {
    errors.push("ci.stack.projectId: must match [A-Za-z0-9][A-Za-z0-9_.-]{0,39}");
  }
  if (stack.exclude !== undefined && !(isStringArray(stack.exclude) && stack.exclude.every((x) => x.length > 0))) errors.push("ci.stack.exclude: must be an array of container names");
}

/** Fail loud on any key not in `allowed` — "one key set, no aliases" (#T11). */
function checkNoExtraKeys(obj, allowed, blockPath, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      errors.push(`${blockPath}.${key}: unknown key (not part of the canonical schema — see plugin/schema/maple.config.schema.json)`);
    }
  }
}

/**
 * @param {object} config parsed maple.config.json
 * @returns {string[]} problems (empty array = valid)
 */
const SECURITY_CONTROLS = ["packageAdd", "necessity", "secretWrite", "localhost", "gitHooks", "continuous"];
const SECURITY_ALWAYS = ["credentialStore", "secretShell", "mcpSurface"];
const SECURITY_MODES = ["off", "warn", "enforce"];

function validateSecurity(sec, errors, now = new Date()) {
  if (!isPlainObject(sec)) { errors.push("security: must be an object"); return; }
  checkNoExtraKeys(sec, ["mode", "enforceAfter", "controls"], "security", errors);
  if (sec.mode !== undefined && !["warn", "enforce"].includes(sec.mode)) errors.push('security.mode: must be "warn" or "enforce"');
  if (sec.enforceAfter !== undefined) {
    const ok = typeof sec.enforceAfter === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sec.enforceAfter) && !Number.isNaN(Date.parse(sec.enforceAfter));
    if (!ok) errors.push("security.enforceAfter: must be a YYYY-MM-DD date");
    else if (Date.parse(sec.enforceAfter) - now.getTime() > 31 * 86400_000) errors.push("security.enforceAfter: at most 30 days ahead (D082) — warn mode is a short trial, not a parking spot");
  }
  if (sec.controls === undefined) return;
  if (!isPlainObject(sec.controls)) { errors.push("security.controls: must be an object"); return; }
  for (const [name, v] of Object.entries(sec.controls)) {
    if (SECURITY_ALWAYS.includes(name)) { errors.push(`security.controls.${name}: always enforced (D082), not configurable`); continue; }
    if (!SECURITY_CONTROLS.includes(name)) { errors.push(`security.controls.${name}: unknown control (known: ${SECURITY_CONTROLS.join(", ")})`); continue; }
    const mode = typeof v === "string" ? v : isPlainObject(v) ? v.mode : null;
    if (typeof v !== "string" && !isPlainObject(v)) errors.push(`security.controls.${name}: must be a mode string or an object`);
    else if (mode !== undefined && !SECURITY_MODES.includes(mode)) errors.push(`security.controls.${name}: mode must be off, warn or enforce`);
  }
}

export function validateConfig(config) {
  const errors = [];

  if (!isPlainObject(config)) {
    return ["root: maple.config.json must contain a JSON object"];
  }
  checkNoExtraKeys(
    config,
    ["$schema", "project", "repo", "worktrees", "docs", "ci", "lint", "sizeCaps", "errorTracker", "loops", "hooks", "jev", "quality", "predeploy", "deps", "supabase", "officeci", "gate", "security", "claimedGreen", "proactivity", "heartbeat", "maplework"],
    "root",
    errors
  );

  if (config.$schema !== undefined && typeof config.$schema !== "string") {
    errors.push("$schema: must be a string");
  }

  // ---- project (required) ----------------------------------------------
  if (!isPlainObject(config.project)) {
    errors.push("project: required object (project.name, project.slug) is missing");
  } else {
    checkNoExtraKeys(config.project, ["name", "slug"], "project", errors);
    if (!isNonEmptyString(config.project.name)) errors.push("project.name: required non-empty string");
    if (!isNonEmptyString(config.project.slug)) {
      errors.push("project.slug: required non-empty string");
    } else if (!/^[a-z0-9-]+$/.test(config.project.slug)) {
      errors.push(`project.slug: "${config.project.slug}" must match ^[a-z0-9-]+$ (lowercase letters, digits, hyphens)`);
    }
  }

  // ---- repo ---------------------------------------------------------------
  if (config.repo !== undefined) {
    if (!isPlainObject(config.repo)) {
      errors.push("repo: must be an object");
    } else {
      checkNoExtraKeys(config.repo, ["prodCheckout", "devCheckout", "prodBranch", "devBranch", "standingLoopBranch", "remote"], "repo", errors);
      for (const key of ["prodCheckout", "devCheckout"]) {
        if (config.repo[key] !== undefined && !isPathShaped(config.repo[key])) errors.push(`repo.${key}: must be a path-shaped string`);
      }
      for (const key of ["prodBranch", "devBranch", "standingLoopBranch", "remote"]) {
        if (config.repo[key] !== undefined && !isNonEmptyString(config.repo[key])) errors.push(`repo.${key}: must be a non-empty string`);
      }
    }
  }

  // ---- worktrees ------------------------------------------------------------
  if (config.worktrees !== undefined) {
    if (!isPlainObject(config.worktrees)) {
      errors.push("worktrees: must be an object");
    } else {
      checkNoExtraKeys(
        config.worktrees,
        ["root", "namePattern", "nodeModulesDirs", "envFiles", "freshDepsCommand", "landDeps", "landInstallCommand", "preview", "lock", "reap"],
        "worktrees",
        errors
      );
      if (config.worktrees.root !== undefined && !isPathShaped(config.worktrees.root)) errors.push("worktrees.root: must be a path-shaped string");
      if (config.worktrees.namePattern !== undefined) {
        if (!isNonEmptyString(config.worktrees.namePattern)) errors.push("worktrees.namePattern: must be a non-empty string");
        else if (!config.worktrees.namePattern.includes("<slug>")) errors.push('worktrees.namePattern: must contain the literal "<slug>" placeholder');
        else {
          // An empty prefix AND suffix (namePattern === "<slug>" exactly)
          // makes maple_is_agent_branch's `case "$1" in "$PREFIX"*"$SUFFIX")`
          // degenerate to `case "$1" in *)` — every branch name, including
          // "main"/"development"/"dev-burner", matches "an agent branch".
          // /wt-land would then accept HEAD=main as a landable agent branch;
          // /wt-reap's merged-branch cleanup could delete the target branch
          // itself. Reject at the config layer rather than let it reach
          // maple-lib.sh at all.
          const idx = config.worktrees.namePattern.indexOf("<slug>");
          const prefix = config.worktrees.namePattern.slice(0, idx);
          const suffix = config.worktrees.namePattern.slice(idx + "<slug>".length);
          if (prefix === "" && suffix === "") {
            errors.push(
              'worktrees.namePattern: "<slug>" alone (no prefix or suffix around the placeholder) would make every branch name look like an agent branch — add a prefix and/or suffix, e.g. "agent/<slug>"'
            );
          }
        }
      }
      if (config.worktrees.nodeModulesDirs !== undefined && !isPathArray(config.worktrees.nodeModulesDirs))
        errors.push("worktrees.nodeModulesDirs: must be an array of path-shaped strings");
      if (config.worktrees.envFiles !== undefined && !isPathArray(config.worktrees.envFiles))
        errors.push("worktrees.envFiles: must be an array of path-shaped strings");
      if (config.worktrees.freshDepsCommand !== undefined && !isNonEmptyString(config.worktrees.freshDepsCommand))
        errors.push("worktrees.freshDepsCommand: must be a non-empty string");
      if (config.worktrees.landDeps !== undefined && !["auto", "link", "install"].includes(config.worktrees.landDeps))
        errors.push("worktrees.landDeps: must be \"auto\", \"link\" or \"install\"");
      if (config.worktrees.landInstallCommand !== undefined && !isNonEmptyString(config.worktrees.landInstallCommand))
        errors.push("worktrees.landInstallCommand: must be a non-empty string");

      if (config.worktrees.preview !== undefined) {
        const p = config.worktrees.preview;
        if (!isPlainObject(p)) errors.push("worktrees.preview: must be an object");
        else {
          checkNoExtraKeys(p, ["port", "workdir", "command", "logFile"], "worktrees.preview", errors);
          if (p.port !== undefined && !isIntMin(p.port, 1)) errors.push("worktrees.preview.port: must be a positive integer");
          if (p.workdir !== undefined && !isPathShaped(p.workdir)) errors.push("worktrees.preview.workdir: must be a path-shaped string");
          if (p.command !== undefined && !isNonEmptyString(p.command)) errors.push("worktrees.preview.command: must be a non-empty string");
          if (p.logFile !== undefined && !isPathShaped(p.logFile)) errors.push("worktrees.preview.logFile: must be a path-shaped string");
        }
      }
      if (config.worktrees.lock !== undefined) {
        const l = config.worktrees.lock;
        if (!isPlainObject(l)) errors.push("worktrees.lock: must be an object");
        else {
          checkNoExtraKeys(l, ["ttlSeconds", "waitSeconds", "pollSeconds"], "worktrees.lock", errors);
          for (const key of ["ttlSeconds", "waitSeconds", "pollSeconds"]) {
            if (l[key] !== undefined && !isIntMin(l[key], 1)) errors.push(`worktrees.lock.${key}: must be a positive integer`);
          }
        }
      }
      if (config.worktrees.reap !== undefined) {
        const r = config.worktrees.reap;
        if (!isPlainObject(r)) errors.push("worktrees.reap: must be an object");
        else {
          checkNoExtraKeys(r, ["staleHours"], "worktrees.reap", errors);
          if (r.staleHours !== undefined && !isIntMin(r.staleHours, 1)) errors.push("worktrees.reap.staleHours: must be a positive integer");
        }
      }
    }
  }

  // ---- docs -----------------------------------------------------------------
  if (config.docs !== undefined) {
    if (!isPlainObject(config.docs)) {
      errors.push("docs: must be an object");
    } else {
      const docsPathKeys = ["root", "index", "decisions", "tasks", "gaps", "goals", "log", "docsIndexJson", "changelog", "intentRepo", "intentFolder"];
      // MJ-1: docs.ephemeralPaths was documented (plugin/README.md,
      // plugin/commands/sync-docs.md) but absent here — the docs block is
      // additionalProperties:false, so a project that set it exactly as
      // documented got a hard validator rejection on every maple_check_config
      // call (every wt-* invocation) and a failing /adopt-standard step 2.
      // It's an array of doc-relative path STRINGS, not a single path, so it
      // gets its own check rather than joining docsPathKeys.
      checkNoExtraKeys(config.docs, [...docsPathKeys, "ephemeralPaths"], "docs", errors);
      for (const key of docsPathKeys) {
        if (config.docs[key] !== undefined && !isPathShaped(config.docs[key])) errors.push(`docs.${key}: must be a path-shaped string`);
      }
      if (config.docs.ephemeralPaths !== undefined && !isPathArray(config.docs.ephemeralPaths)) {
        errors.push("docs.ephemeralPaths: must be an array of path-shaped strings");
      }
    }
  }

  // ---- ci ---------------------------------------------------------------------
  if (config.ci !== undefined) {
    if (!isPlainObject(config.ci)) {
      errors.push("ci: must be an object");
    } else {
      checkNoExtraKeys(config.ci, ["tiers", "prePushTier", "stack"], "ci", errors);
      validateCiStack(config.ci.stack, errors);
      if (config.ci.tiers !== undefined) {
        if (!isPlainObject(config.ci.tiers)) errors.push("ci.tiers: must be an object");
        else {
          for (const [name, cmd] of Object.entries(config.ci.tiers)) {
            if (!isNonEmptyString(cmd)) errors.push(`ci.tiers.${name}: must be a non-empty command string`);
          }
        }
      }
      if (config.ci.prePushTier !== undefined && !isNonEmptyString(config.ci.prePushTier)) errors.push("ci.prePushTier: must be a non-empty string");
    }
  }

  // ---- lint ---------------------------------------------------------------------
  if (config.lint !== undefined) {
    if (!isPlainObject(config.lint)) {
      errors.push("lint: must be an object");
    } else {
      checkNoExtraKeys(config.lint, ["roots", "maxWarnings"], "lint", errors);
      if (config.lint.roots !== undefined && !isPathArray(config.lint.roots)) errors.push("lint.roots: must be an array of path-shaped strings");
      if (config.lint.maxWarnings !== undefined && !isIntMin(config.lint.maxWarnings, 0)) errors.push("lint.maxWarnings: must be a non-negative integer");
    }
  }

  // ---- sizeCaps -------------------------------------------------------------------
  if (config.sizeCaps !== undefined) {
    if (!isPlainObject(config.sizeCaps)) {
      errors.push("sizeCaps: must be an object");
    } else {
      const capKeys = ["hook", "component", "service", "route"];
      checkNoExtraKeys(config.sizeCaps, capKeys, "sizeCaps", errors);
      for (const key of capKeys) {
        if (config.sizeCaps[key] !== undefined && !isIntMin(config.sizeCaps[key], 1)) errors.push(`sizeCaps.${key}: must be a positive integer`);
      }
    }
  }

  // ---- errorTracker -----------------------------------------------------------------
  if (config.errorTracker !== undefined) {
    if (!isPlainObject(config.errorTracker)) {
      errors.push("errorTracker: must be an object");
    } else {
      checkNoExtraKeys(
        config.errorTracker,
        ["provider", "endpoint", "readTokenRef", "writeTokenRef", "sentryProject", "livePreviewUrl", "query", "verification"],
        "errorTracker",
        errors
      );
      if (config.errorTracker.provider !== undefined && !ERROR_TRACKER_PROVIDERS.includes(config.errorTracker.provider)) {
        errors.push(`errorTracker.provider: must be one of ${JSON.stringify(ERROR_TRACKER_PROVIDERS)}, got ${JSON.stringify(config.errorTracker.provider)}`);
      }
      for (const key of ["endpoint", "readTokenRef", "writeTokenRef", "sentryProject", "livePreviewUrl"]) {
        if (config.errorTracker[key] !== undefined && !isNullableString(config.errorTracker[key])) errors.push(`errorTracker.${key}: must be a string or null`);
      }
      if (config.errorTracker.query !== undefined && typeof config.errorTracker.query !== "string") {
        errors.push("errorTracker.query: must be a string");
      }
      if (config.errorTracker.verification !== undefined) {
        const v = config.errorTracker.verification;
        if (!isPlainObject(v)) errors.push("errorTracker.verification: must be an object");
        else {
          checkNoExtraKeys(v, ["t1", "t2", "t3", "t4", "t5"], "errorTracker.verification", errors);
          if (v.t1 !== undefined && !isStringArray(v.t1)) errors.push("errorTracker.verification.t1: must be an array of strings");
          if (v.t2 !== undefined) {
            if (!isPlainObject(v.t2)) errors.push("errorTracker.verification.t2: must be an object");
            else {
              checkNoExtraKeys(v.t2, ["pushCommand", "ciWatchCommand"], "errorTracker.verification.t2", errors);
              if (v.t2.pushCommand !== undefined && typeof v.t2.pushCommand !== "string") errors.push("errorTracker.verification.t2.pushCommand: must be a string");
              if (v.t2.ciWatchCommand !== undefined && typeof v.t2.ciWatchCommand !== "string") errors.push("errorTracker.verification.t2.ciWatchCommand: must be a string");
            }
          }
          if (v.t3 !== undefined) {
            if (!isPlainObject(v.t3)) errors.push("errorTracker.verification.t3: must be an object");
            else {
              checkNoExtraKeys(v.t3, ["deployUrlTemplate", "waitSeconds"], "errorTracker.verification.t3", errors);
              if (v.t3.deployUrlTemplate !== undefined && typeof v.t3.deployUrlTemplate !== "string")
                errors.push("errorTracker.verification.t3.deployUrlTemplate: must be a string");
              if (v.t3.waitSeconds !== undefined && !isIntMin(v.t3.waitSeconds, 0)) errors.push("errorTracker.verification.t3.waitSeconds: must be a non-negative integer");
            }
          }
          if (v.t4 !== undefined) {
            if (!isPlainObject(v.t4)) errors.push("errorTracker.verification.t4: must be an object");
            else {
              checkNoExtraKeys(v.t4, ["enabled"], "errorTracker.verification.t4", errors);
              if (v.t4.enabled !== undefined && !isBool(v.t4.enabled)) errors.push("errorTracker.verification.t4.enabled: must be a boolean");
            }
          }
          if (v.t5 !== undefined) {
            if (!isPlainObject(v.t5)) errors.push("errorTracker.verification.t5: must be an object");
            else {
              checkNoExtraKeys(v.t5, ["waitMinutes"], "errorTracker.verification.t5", errors);
              if (v.t5.waitMinutes !== undefined && !isIntMin(v.t5.waitMinutes, 0)) errors.push("errorTracker.verification.t5.waitMinutes: must be a non-negative integer");
            }
          }
        }
      }
    }
  }

  // ---- loops ------------------------------------------------------------------------
  if (config.loops !== undefined) {
    if (!isPlainObject(config.loops)) {
      errors.push("loops: must be an object");
    } else {
      checkNoExtraKeys(config.loops, ["enabled", "budgetPerCycle", "weights", "cooldownCycles", "sessionCap"], "loops", errors);
      if (config.loops.enabled !== undefined) {
        if (!isStringArray(config.loops.enabled)) errors.push("loops.enabled: must be an array of strings");
        else {
          for (const name of config.loops.enabled) {
            if (!LOOP_NAMES.includes(name)) errors.push(`loops.enabled: "${name}" is not one of ${JSON.stringify(LOOP_NAMES)}`);
          }
        }
      }
      if (config.loops.budgetPerCycle !== undefined) {
        const b = config.loops.budgetPerCycle;
        if (!isPlainObject(b)) errors.push("loops.budgetPerCycle: must be an object");
        else {
          checkNoExtraKeys(b, ["turns", "minutes", "toolCalls"], "loops.budgetPerCycle", errors);
          if (b.turns !== undefined && !isIntMin(b.turns, 1)) errors.push("loops.budgetPerCycle.turns: must be a positive integer");
          if (b.minutes !== undefined && !isIntMin(b.minutes, 1)) errors.push("loops.budgetPerCycle.minutes: must be a positive integer");
          // B2: loop-budget-guard.mjs's own runaway backstop over RAW TOOL
          // CALLS — a different unit from `turns` (loop iterations). Kept
          // as its own key precisely so it's never confused with/defaulted
          // from `turns` again.
          if (b.toolCalls !== undefined && !isIntMin(b.toolCalls, 1)) errors.push("loops.budgetPerCycle.toolCalls: must be a positive integer");
        }
      }
      // ---- loops.weights / .cooldownCycles / .sessionCap (plugin extensions,
      // docs/tasks.md #T8 — pick-loop.mjs / budget.mjs) --------------------------
      if (config.loops.weights !== undefined) {
        if (!isPlainObject(config.loops.weights)) {
          errors.push("loops.weights: must be an object");
        } else {
          for (const [name, w] of Object.entries(config.loops.weights)) {
            if (!LOOP_NAMES.includes(name)) errors.push(`loops.weights: "${name}" is not one of ${JSON.stringify(LOOP_NAMES)}`);
            if (!isIntMin(w, 1)) errors.push(`loops.weights.${name}: must be a positive integer`);
          }
        }
      }
      if (config.loops.cooldownCycles !== undefined && !isIntMin(config.loops.cooldownCycles, 0)) {
        errors.push("loops.cooldownCycles: must be a non-negative integer");
      }
      if (config.loops.sessionCap !== undefined) {
        const sc = config.loops.sessionCap;
        if (!isPlainObject(sc)) {
          errors.push("loops.sessionCap: must be an object");
        } else {
          checkNoExtraKeys(sc, ["cycles", "hours"], "loops.sessionCap", errors);
          if (sc.cycles !== undefined && !isIntMin(sc.cycles, 1)) errors.push("loops.sessionCap.cycles: must be a positive integer");
          if (sc.hours !== undefined && !isIntMin(sc.hours, 1)) errors.push("loops.sessionCap.hours: must be a positive integer");
        }
      }
    }
  }

  // ---- predeploy (D060) ----------------------------------------------------------------
  errors.push(...validatePredeploy(config));

  // ---- gate (heavy stamp carry-over, D###; authoritative rules: gate/heavy-carry-rules.mjs) ----
  errors.push(...validateGate(config.gate));

  // ---- deps (D064) ------------------------------------------------------------------
  // Shape only; that each `decision` exists in the ledger is verified at run time by
  // plugin/scripts/deps/exceptions.mjs (the validator has no docs paths to read).
  if (config.deps !== undefined) {
    if (!isPlainObject(config.deps)) {
      errors.push("deps: must be an object");
    } else {
      checkNoExtraKeys(config.deps, ["exceptions"], "deps", errors);
      const ex = config.deps.exceptions;
      if (ex !== undefined && !Array.isArray(ex)) errors.push("deps.exceptions: must be an array");
      else if (Array.isArray(ex)) {
        ex.forEach((e, i) => {
          const at = `deps.exceptions[${i}]`;
          if (!isPlainObject(e)) return errors.push(`${at}: must be an object`);
          checkNoExtraKeys(e, ["name", "range", "decision", "why"], at, errors);
          if (!isNonEmptyString(e.name)) errors.push(`${at}.name: must be a non-empty string`);
          if (e.range !== undefined && typeof e.range !== "string") errors.push(`${at}.range: must be a string`);
          if (typeof e.decision !== "string" || !/^D\d{3,}$/.test(e.decision)) errors.push(`${at}.decision: must be a decision id like "D064"`);
          if (typeof e.why !== "string" || e.why.trim().length < 10) errors.push(`${at}.why: must be a string of at least 10 characters`);
        });
      }
    }
  }

  // ---- supabase (D065: which Supabase projects the MCP guard treats as dev vs production) ----
  if (config.supabase !== undefined) {
    if (!isPlainObject(config.supabase)) {
      errors.push("supabase: must be an object");
    } else {
      checkNoExtraKeys(config.supabase, ["devProjectRefs", "prodProjectRefs"], "supabase", errors);
      for (const key of ["devProjectRefs", "prodProjectRefs"]) {
        const v = config.supabase[key];
        if (v === undefined) continue;
        if (!isStringArray(v) || v.some((r) => r.trim() === "")) errors.push(`supabase.${key}: must be an array of non-empty project ref strings`);
      }
      const dev = config.supabase.devProjectRefs;
      const prod = config.supabase.prodProjectRefs;
      if (isStringArray(dev) && isStringArray(prod)) {
        for (const r of dev) if (prod.includes(r)) errors.push(`supabase: ref "${r}" is listed as both a dev and a prod project`);
      }
    }
  }

  // ---- officeci (D073: the coordinator `gate-cli attest` talks to; committed so a change is a reviewable diff) ----
  if (config.officeci !== undefined) {
    if (!isPlainObject(config.officeci)) {
      errors.push("officeci: must be an object");
    } else {
      checkNoExtraKeys(config.officeci, ["url"], "officeci", errors);
      const u = config.officeci.url;
      if (u !== undefined && !(typeof u === "string" && /^https?:\/\/[^\s/]+\S*$/i.test(u))) errors.push("officeci.url: must be an http(s) URL");
    }
  }

  // ---- claimedGreen (BETA, opt-in Stop hook; docs/claimed-green.md) ----
  if (config.claimedGreen !== undefined) {
    const cg = config.claimedGreen;
    if (!isPlainObject(cg)) {
      errors.push("claimedGreen: must be an object");
    } else {
      checkNoExtraKeys(cg, ["mode", "gates", "ledger", "events"], "claimedGreen", errors);
      if (cg.mode !== "warn" && cg.mode !== "block") errors.push("claimedGreen.mode: required, must be warn or block");
      if (!(Array.isArray(cg.gates) && cg.gates.every((g) => typeof g === "string" && g.length > 0))) errors.push("claimedGreen.gates: required, must be an array of non-empty strings");
      for (const k of ["ledger", "events"]) if (cg[k] !== undefined && !(typeof cg[k] === "string" && cg[k].length > 0)) errors.push(`claimedGreen.${k}: must be a non-empty string`);
    }
  }

  // ---- proactivity (BETA, opt-in Stop + reminder hooks; docs/proactivity.md) ----
  if (config.proactivity !== undefined) {
    const pr = config.proactivity;
    if (!isPlainObject(pr)) {
      errors.push("proactivity: must be an object");
    } else {
      checkNoExtraKeys(pr, ["mode", "reminders", "events", "board"], "proactivity", errors);
      if (pr.mode !== "warn" && pr.mode !== "block") errors.push("proactivity.mode: required, must be warn or block");
      for (const k of ["reminders", "events"]) if (pr[k] !== undefined && !(typeof pr[k] === "string" && pr[k].length > 0)) errors.push(`proactivity.${k}: must be a non-empty string`);
      if (pr.board !== undefined) {
        if (!isPlainObject(pr.board)) errors.push("proactivity.board: must be an object");
        else {
          checkNoExtraKeys(pr.board, ["url", "tokenCredential"], "proactivity.board", errors);
          if (!(typeof pr.board.url === "string" && pr.board.url.length > 0)) errors.push("proactivity.board.url: required, must be a non-empty string");
          if (pr.board.tokenCredential !== undefined && !(typeof pr.board.tokenCredential === "string" && pr.board.tokenCredential.length > 0)) errors.push("proactivity.board.tokenCredential: must be a non-empty string");
        }
      }
    }
  }

  // ---- heartbeat (BETA, opt-in session heartbeat hook; docs/heartbeat.md) ----
  if (config.heartbeat !== undefined) {
    const hb = config.heartbeat;
    if (!isPlainObject(hb)) {
      errors.push("heartbeat: must be an object");
    } else {
      checkNoExtraKeys(hb, ["url", "credential", "roles", "minIntervalSec", "events"], "heartbeat", errors);
      let urlOk = false;
      try {
        const u = new URL(hb.url);
        urlOk = u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
      } catch { /* invalid */ }
      if (!urlOk) errors.push("heartbeat.url: required, must be an https URL (http only for localhost)");
      if (!isNonEmptyString(hb.credential)) errors.push("heartbeat.credential: required non-empty string (Credential Manager target name)");
      if (hb.roles !== undefined && !(Array.isArray(hb.roles) && hb.roles.length > 0 && hb.roles.every(isNonEmptyString))) errors.push("heartbeat.roles: must be a non-empty array of non-empty strings");
      if (hb.minIntervalSec !== undefined && !(Number.isInteger(hb.minIntervalSec) && hb.minIntervalSec >= 1)) errors.push("heartbeat.minIntervalSec: must be an integer >= 1");
      if (hb.events !== undefined && !isNonEmptyString(hb.events)) errors.push("heartbeat.events: must be a non-empty string");
    }
  }

  // ---- maplework (session tickets; docs/session-tickets.md) ----
  if (config.maplework !== undefined) {
    const mw = config.maplework;
    if (!isPlainObject(mw)) {
      errors.push("maplework: must be an object");
    } else {
      checkNoExtraKeys(mw, ["tickets", "writeTokenRef", "heartbeatMinutes", "pmSession"], "maplework", errors);
      if (mw.tickets !== undefined && !["off", "warn", "block"].includes(mw.tickets)) errors.push("maplework.tickets: must be \"off\", \"warn\" or \"block\"");
      if (mw.heartbeatMinutes !== undefined && !(Number.isInteger(mw.heartbeatMinutes) && mw.heartbeatMinutes >= 1)) errors.push("maplework.heartbeatMinutes: must be a whole number of minutes, 1 or more (default 50)");
      if (mw.writeTokenRef !== undefined && !isNonEmptyString(mw.writeTokenRef)) errors.push("maplework.writeTokenRef: must be a non-empty string (Credential Manager target name)");
      if (mw.pmSession !== undefined && !isNonEmptyString(mw.pmSession)) errors.push("maplework.pmSession: must be a non-empty string (the PM session name, never a person)");
    }
  }

  // ---- security (D082: one block, warn first, enforce from enforceAfter; see docs/security-guardrails.md) ----
  if (config.security !== undefined) {
    validateSecurity(config.security, errors);
  }

  // ---- hooks ------------------------------------------------------------------------
  if (config.hooks !== undefined) {
    if (!isPlainObject(config.hooks)) {
      errors.push("hooks: must be an object");
    } else {
      checkNoExtraKeys(config.hooks, ["bashGuard", "writeAllow", "writeGuard"], "hooks", errors);
      if (config.hooks.writeGuard !== undefined && !["off", "warn", "deny"].includes(config.hooks.writeGuard)) errors.push("hooks.writeGuard: must be \"off\", \"warn\" or \"deny\"");
      if (config.hooks.writeAllow !== undefined && !(Array.isArray(config.hooks.writeAllow) && config.hooks.writeAllow.every((x) => typeof x === "string")))
        errors.push("hooks.writeAllow: must be an array of folder paths (strings)");
      if (config.hooks.bashGuard !== undefined) {
        const bg = config.hooks.bashGuard;
        if (!isPlainObject(bg)) errors.push("hooks.bashGuard: must be an object");
        else {
          checkNoExtraKeys(bg, ["cwdGuardEnabled", "pushGuardEnabled", "pushGuardMinTimeoutMs", "cleanGuardEnabled", "linkGuardEnabled"], "hooks.bashGuard", errors);
          if (bg.linkGuardEnabled !== undefined && !isBool(bg.linkGuardEnabled)) errors.push("hooks.bashGuard.linkGuardEnabled: must be a boolean");
          if (bg.cleanGuardEnabled !== undefined && !isBool(bg.cleanGuardEnabled)) errors.push("hooks.bashGuard.cleanGuardEnabled: must be a boolean");
          if (bg.cwdGuardEnabled !== undefined && !isBool(bg.cwdGuardEnabled)) errors.push("hooks.bashGuard.cwdGuardEnabled: must be a boolean");
          if (bg.pushGuardEnabled !== undefined && !isBool(bg.pushGuardEnabled)) errors.push("hooks.bashGuard.pushGuardEnabled: must be a boolean");
          if (bg.pushGuardMinTimeoutMs !== undefined && !isIntMin(bg.pushGuardMinTimeoutMs, 0))
            errors.push("hooks.bashGuard.pushGuardMinTimeoutMs: must be a non-negative integer");
        }
      }
    }
  }

  // ---- jev --------------------------------------------------------------------------
  if (config.jev !== undefined) {
    if (!isPlainObject(config.jev)) {
      errors.push("jev: must be an object");
    } else {
      checkNoExtraKeys(config.jev, ["enabled", "credentialTarget", "confidenceFloor", "timeoutMs", "credentialCacheTtlSeconds"], "jev", errors);
      if (config.jev.enabled !== undefined && !isBool(config.jev.enabled)) errors.push("jev.enabled: must be a boolean");
      if (config.jev.credentialTarget !== undefined && !isNullableString(config.jev.credentialTarget)) errors.push("jev.credentialTarget: must be a string or null");
      if (config.jev.confidenceFloor !== undefined && (typeof config.jev.confidenceFloor !== "number" || config.jev.confidenceFloor < 0 || config.jev.confidenceFloor > 1)) {
        errors.push("jev.confidenceFloor: must be a number between 0 and 1");
      }
      if (config.jev.timeoutMs !== undefined && !isIntMin(config.jev.timeoutMs, 1)) errors.push("jev.timeoutMs: must be a positive integer");
      if (config.jev.credentialCacheTtlSeconds !== undefined && !isIntMin(config.jev.credentialCacheTtlSeconds, 0)) {
        errors.push("jev.credentialCacheTtlSeconds: must be a non-negative integer");
      }
    }
  }

  // ---- quality ------------------------------------------------------------------------
  if (config.quality !== undefined) {
    if (!isPlainObject(config.quality)) {
      errors.push("quality: must be an object");
    } else {
      checkNoExtraKeys(config.quality, ["jevAudit"], "quality", errors);
      if (config.quality.jevAudit !== undefined) {
        const q = config.quality.jevAudit;
        if (!isPlainObject(q)) {
          errors.push("quality.jevAudit: must be an object");
        } else {
          checkNoExtraKeys(
            q,
            [
              "enabled", "slug", "baseBranch", "scopeDirs", "extensions", "excludeGlobs",
              "denylistPatterns", "denylistFiles", "denylistDirs", "moduleLabels",
              "trivialMaxStatements", "trivialMaxLines", "maxSourceBytes",
              "shingleSize", "jaccardThreshold", "jevPairCap", "thresholds",
            ],
            "quality.jevAudit",
            errors
          );
          if (q.enabled !== undefined && !isBool(q.enabled)) errors.push("quality.jevAudit.enabled: must be a boolean");
          if (q.slug !== undefined && !isNonEmptyString(q.slug)) errors.push("quality.jevAudit.slug: must be a non-empty string");
          if (q.baseBranch !== undefined && !isNonEmptyString(q.baseBranch)) errors.push("quality.jevAudit.baseBranch: must be a non-empty string");
          if (q.scopeDirs !== undefined && !isPathArray(q.scopeDirs)) errors.push("quality.jevAudit.scopeDirs: must be an array of path-shaped strings");
          if (q.extensions !== undefined && !isStringArray(q.extensions)) errors.push("quality.jevAudit.extensions: must be an array of strings");
          if (q.excludeGlobs !== undefined && !isStringArray(q.excludeGlobs)) errors.push("quality.jevAudit.excludeGlobs: must be an array of strings");
          if (q.denylistPatterns !== undefined && !isStringArray(q.denylistPatterns)) errors.push("quality.jevAudit.denylistPatterns: must be an array of strings");
          if (q.denylistFiles !== undefined && !isPathArray(q.denylistFiles)) errors.push("quality.jevAudit.denylistFiles: must be an array of path-shaped strings");
          if (q.denylistDirs !== undefined && !isPathArray(q.denylistDirs)) errors.push("quality.jevAudit.denylistDirs: must be an array of path-shaped strings");
          if (q.moduleLabels !== undefined) {
            if (!isPlainObject(q.moduleLabels)) errors.push("quality.jevAudit.moduleLabels: must be an object");
            else {
              for (const [k, v] of Object.entries(q.moduleLabels)) {
                if (!isNonEmptyString(v)) errors.push(`quality.jevAudit.moduleLabels.${k}: must be a non-empty string`);
              }
            }
          }
          for (const key of ["trivialMaxStatements", "trivialMaxLines", "maxSourceBytes", "shingleSize"]) {
            if (q[key] !== undefined && !isIntMin(q[key], 1)) errors.push(`quality.jevAudit.${key}: must be a positive integer`);
          }
          if (q.jevPairCap !== undefined && !isIntMin(q.jevPairCap, 0)) errors.push("quality.jevAudit.jevPairCap: must be a non-negative integer");
          if (q.jaccardThreshold !== undefined && (typeof q.jaccardThreshold !== "number" || q.jaccardThreshold < 0 || q.jaccardThreshold > 1)) {
            errors.push("quality.jevAudit.jaccardThreshold: must be a number between 0 and 1");
          }
          if (q.thresholds !== undefined) {
            const t = q.thresholds;
            if (!isPlainObject(t)) {
              errors.push("quality.jevAudit.thresholds: must be an object");
            } else {
              const zeroToOne = ["nearDuplicateProbability", "securityConfidenceFloor", "canFailFloor", "errorHandlingCeiling"];
              const zeroToFour = ["securityScoreFloor", "efficiencyScoreFloor"];
              checkNoExtraKeys(t, [...zeroToOne, ...zeroToFour], "quality.jevAudit.thresholds", errors);
              for (const key of zeroToOne) {
                if (t[key] !== undefined && (typeof t[key] !== "number" || t[key] < 0 || t[key] > 1)) errors.push(`quality.jevAudit.thresholds.${key}: must be a number between 0 and 1`);
              }
              for (const key of zeroToFour) {
                if (t[key] !== undefined && (typeof t[key] !== "number" || t[key] < 0 || t[key] > 4)) errors.push(`quality.jevAudit.thresholds.${key}: must be a number between 0 and 4`);
              }
            }
          }
        }
      }
    }
  }

  return errors;
}

// ---- CLI --------------------------------------------------------------------------

function defaultRoot() {
  return process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

function main() {
  const argPath = process.argv[2];
  const configPath = argPath ? resolve(argPath) : resolve(defaultRoot(), "maple.config.json");

  if (!existsSync(configPath)) {
    console.log(`OK — no maple.config.json at ${configPath} (every command's own defaults apply)`);
    process.exit(0);
  }

  let raw;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch (e) {
    console.error(`FAILED to read ${configPath}: ${e.message}`);
    process.exit(1);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.error(`INVALID JSON in ${configPath}: ${e.message}`);
    process.exit(1);
  }

  const errors = validateConfig(parsed);
  if (errors.length === 0) {
    console.log(`OK — ${configPath} is valid.`);
    process.exit(0);
  }

  console.error(`${configPath} — ${errors.length} problem(s):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

function isMain() {
  if (!process.argv[1]) return false;
  const argvUrl = new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href;
  return import.meta.url === argvUrl;
}

if (isMain()) {
  main();
}
