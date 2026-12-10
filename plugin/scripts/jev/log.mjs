#!/usr/bin/env node
/**
 * log.mjs — local JSONL decision log so routing/validation quality can be
 * reviewed later (plugin/scripts/jev/report.mjs reads this back).
 *
 * Lives at `<git top level>/.maple/jev-decisions.jsonl` (see logHome), gitignored:
 * the top-level .gitignore gets a `.maple/` line only when git does not already
 * ignore it, and no .gitignore is ever written in a sub-folder. Never
 * throws: a logging failure must not break the routing/validation call it
 * is recording.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const DIR_NAME = ".maple";
const FILE_NAME = "jev-decisions.jsonl";

const git = (cwd, args) => {
  try {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, timeout: 4000 });
    return r.status === 0 ? String(r.stdout).trim() : null;
  } catch {
    return null;
  }
};

/**
 * Where the log lives: the top of the git checkout that contains `root`, never the
 * sub-folder a caller happened to run from. Callers pass their cwd; writing
 * `.maple/` plus a `.gitignore` there dirtied main checkouts (a desk that needs a
 * clean tree refused to start). Outside git, `root` itself.
 */
export function logHome(root) {
  const top = existsSync(root) ? git(root, ["rev-parse", "--show-toplevel"]) : null;
  return { home: top || root, inGit: Boolean(top) };
}

/** Appends `.maple/` to the top-level .gitignore only when git does not already ignore it. Never writes a .gitignore anywhere else. */
function ensureGitignored(home) {
  if (git(home, ["check-ignore", "-q", `${DIR_NAME}/x`]) !== null) return; // already ignored (exit 0)
  const root = home;
  const giPath = join(root, ".gitignore");
  const entry = `${DIR_NAME}/`;
  try {
    const existing = existsSync(giPath) ? readFileSync(giPath, "utf8") : "";
    if (existing.split(/\r?\n/).some((l) => l.trim() === entry || l.trim() === DIR_NAME)) return;
    const sep = existing && !existing.endsWith("\n") ? "\n" : "";
    writeFileSync(giPath, `${existing}${sep}\n# maple-standard jev decision log (plugin/scripts/jev/log.mjs)\n${entry}\n`);
  } catch {
    /* best-effort — never block the caller over .gitignore hygiene */
  }
}

/**
 * @param {string} root project root
 * @param {object} record plain-JSON-serializable record. Caller is
 *   responsible for redaction (see redact.mjs) — this module writes
 *   whatever it's given.
 */
export function logDecision(root, record) {
  try {
    const { home, inGit } = logHome(root);
    const dir = join(home, DIR_NAME);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      if (inGit) ensureGitignored(home);
    }
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`;
    appendFileSync(join(dir, FILE_NAME), line, "utf8");
  } catch {
    /* logging is best-effort and must never throw into the caller */
  }
}

/** @param {string} root @returns {object[]} */
export function readDecisions(root) {
  const path = join(logHome(root).home, DIR_NAME, FILE_NAME);
  if (!existsSync(path)) return [];
  try {
    return readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export const LOG_FILE_NAME = FILE_NAME;
export const LOG_DIR_NAME = DIR_NAME;
