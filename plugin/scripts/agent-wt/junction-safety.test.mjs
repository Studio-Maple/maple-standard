#!/usr/bin/env node
/**
 * junction-safety.test.mjs — regression test for the gutted-node_modules
 * incident (a consuming project, 2026-07-28..30).
 *
 * `git worktree remove --force` FOLLOWS NTFS junctions during its recursive
 * delete: it empties the junction TARGET and leaves the dir. Next.js/
 * Turbopack writes junctions under `.next/node_modules/`
 * (require-in-the-middle-<hash> / import-in-the-middle-<hash> — the Sentry
 * require-hook packages Next externalizes) targeting the MAIN checkout's
 * real `.pnpm` package dirs, so tearing down a worktree gutted the main
 * tree's real packages three times in three days. maple_remove_worktree
 * must strip every reparse point inside the worktree (the links themselves,
 * never their targets) before any deleter runs.
 *
 * D069 (2026-10-07, a consuming project): the removal is also FAIL-CLOSED. A plugin
 * cache update deleted the lib's own dir mid-reap, the strip silently
 * no-oped, and only luck saved the main node_modules. Scenarios:
 *   (a) strip tool missing  -> refuse loudly, delete nothing
 *   (b) strip "succeeds" but a link remains -> the independent re-scan refuses
 *   (c) normal path -> link stripped, worktree gone, sentinel survives
 * On POSIX every deleter unlinks symlinks safely, so (c) passes trivially
 * there; the Windows-specific regression runs for real on Windows machines.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === "win32";
// Git Bash paths: forward slashes keep bash from eating backslashes.
const posixish = (p) => p.replaceAll("\\", "/");

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

// bash is required to source maple-lib.sh (Git Bash on Windows). A machine
// without it can't run the worktree flow at all — skip, don't fail.
if (sh("bash", ["-c", "echo ok"]).status !== 0) {
  console.log("SKIP: bash not on PATH — the agent-wt scripts (and this test) need it.");
  process.exit(0);
}

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};

/** Sandbox: main/pkg sentinel + a repo + a worktree holding a link to the sentinel. */
function scenario(sb) {
  const mainPkg = join(sb, "main", "pkg");
  mkdirSync(mainPkg, { recursive: true });
  writeFileSync(join(mainPkg, "a.js"), "real file A\n");
  writeFileSync(join(mainPkg, "b.js"), "real file B\n");
  const repo = join(sb, "repo");
  mkdirSync(repo);
  sh("git", ["init", "-q", "-b", "main"], { cwd: repo });
  sh(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"],
    { cwd: repo },
  );
  const wt = join(sb, "wtree");
  const add = sh("git", ["worktree", "add", "-q", wt, "-b", "tbr"], { cwd: repo });
  if (add.status !== 0) {
    console.log(`SKIP: git worktree add failed in the sandbox — ${String(add.stderr).trim()}`);
    process.exit(0);
  }
  // The hazard: a link inside build output whose target is OUTSIDE the
  // worktree — exactly what Turbopack leaves in .next/node_modules/.
  const linkParent = join(wt, ".next", "node_modules");
  mkdirSync(linkParent, { recursive: true });
  const link = join(linkParent, "pkg-hash123");
  if (IS_WIN) {
    const mk = sh("cmd", ["/c", "mklink", "/J", link, mainPkg]);
    if (mk.status !== 0) {
      console.log(`SKIP: cannot create a junction here — ${String(mk.stderr).trim()}`);
      process.exit(0);
    }
  } else {
    sh("ln", ["-s", mainPkg, link]);
  }
  return { mainPkg, repo, wt, link };
}

const sentinelOk = (mainPkg) => existsSync(mainPkg) && readdirSync(mainPkg).length === 2;
const linkExists = (p) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** Copy the agent-wt dir so a scenario can break/replace one tool without touching the real one. */
function copyLibDir(sb) {
  const dir = join(sb, "libcopy");
  mkdirSync(dir);
  for (const f of readdirSync(HERE)) {
    if (/\.(mjs|sh)$/.test(f) && !/\.test\./.test(f)) copyFileSync(join(HERE, f), join(dir, f));
  }
  return dir;
}

const REMOVE = 'set -euo pipefail; cd "$1"; . "$2"; maple_remove_worktree "$3"';

/** Run maple_remove_worktree from libDir with no plugin root / cache / repo plugin/ to fall back on. */
function removeIsolated(libDir, { repo, wt }, sb) {
  const home = join(sb, "home");
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.MAPLE_MAIN_ROOT;
  return sh(
    "bash",
    ["-c", REMOVE, "bash", posixish(repo), posixish(join(libDir, "maple-lib.sh")), posixish(wt)],
    { env },
  );
}

function inSandbox(fn) {
  const sb = mkdtempSync(join(tmpdir(), "maple-junction-"));
  try {
    fn(sb, scenario(sb));
  } finally {
    rmSync(sb, { recursive: true, force: true });
  }
}

// (c) normal path: the real lib.
inSandbox((sb, sc) => {
  const r = sh("bash", [
    "-c",
    REMOVE,
    "bash",
    posixish(sc.repo),
    posixish(join(HERE, "maple-lib.sh")),
    posixish(sc.wt),
  ]);
  check(
    "(c) maple_remove_worktree completed",
    r.status === 0,
    r.status === 0 ? "" : String(r.stderr).trim().split("\n").slice(-2).join(" | "),
  );
  const survivors = existsSync(sc.mainPkg) ? readdirSync(sc.mainPkg) : null;
  check(
    "(c) link TARGET's real files survive the teardown",
    survivors !== null && survivors.length === 2,
    `main/pkg = ${survivors === null ? "DIR GONE" : survivors.join(",") || "EMPTY (gutted!)"}`,
  );
  check("(c) worktree dir is gone", !existsSync(sc.wt));
});

// (a) strip tool missing (plugin cache updated mid-run): refuse loudly, delete NOTHING.
inSandbox((sb, sc) => {
  const libDir = copyLibDir(sb);
  rmSync(join(libDir, "strip-links.mjs"));
  const r = removeIsolated(libDir, sc, sb);
  check("(a) missing strip tool -> non-zero exit", r.status !== 0, `status ${r.status}`);
  check("(a) loud error printed", /NOT removing/.test(String(r.stderr)), String(r.stderr).trim().slice(-160));
  check("(a) worktree and link untouched", existsSync(sc.wt) && linkExists(sc.link));
  check("(a) sentinel behind the link survives", sentinelOk(sc.mainPkg));
});

// (b) a strip that exits 0 but leaves the link: the independent re-scan must refuse.
inSandbox((sb, sc) => {
  const libDir = copyLibDir(sb);
  writeFileSync(join(libDir, "strip-links.mjs"), "process.exit(0);\n");
  const r = removeIsolated(libDir, sc, sb);
  check("(b) link survives a no-op strip -> non-zero exit", r.status !== 0, `status ${r.status}`);
  check("(b) loud error printed", /links remain/.test(String(r.stderr)), String(r.stderr).trim().slice(-160));
  check("(b) worktree and link untouched", existsSync(sc.wt) && linkExists(sc.link));
  check("(b) sentinel behind the link survives", sentinelOk(sc.mainPkg));
});

// ── land-queue integration worktree (`_land`): the 2026-12-07 MapleWork incident shape ──────────────────────────
// Aborted/failed lands used to leave `_land` behind (or an agent force-removed it by hand). Its node_modules is a
// junction/symlink into the MAIN checkout; any deleter that follows it empties the main install. Every teardown
// path must strip the link first: the trap (abort / signal), the success/red-gate/conflict drop, and the startup
// self-heal of a stale `_land`.
function landScenario(sb) {
  const repo = join(sb, "repo");
  mkdirSync(join(repo, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(repo, "node_modules", "pkg", "index.js"), "real\n");
  writeFileSync(join(repo, "node_modules", "root.txt"), "real\n");
  writeFileSync(join(repo, "rootfile.txt"), "real\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.worktrees/\n");
  sh("git", ["init", "-q", "-b", "main"], { cwd: repo });
  sh("git", ["add", "-A"], { cwd: repo });
  sh("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"], { cwd: repo });
  return repo;
}
const nmIntact = (repo) =>
  existsSync(join(repo, "node_modules", "pkg", "index.js")) &&
  existsSync(join(repo, "node_modules", "root.txt")) &&
  existsSync(join(repo, "rootfile.txt"));

/** Run a bash body inside the repo with maple-lib + maple-queue sourced. Args: $1 repo (posix), $2 lib dir (posix). */
function landBash(repo, body) {
  const script = `set -uo pipefail; cd "$1"; . "$2/maple-lib.sh"; . "$2/maple-queue.sh"; ${body}`;
  return sh("bash", ["-c", script, "bash", posixish(repo), posixish(HERE)], {
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: posixish(join(HERE, "..", "..")), MAPLE_WT_ROOT: posixish(join(repo, ".worktrees")) },
  });
}

for (const [label, body] of [
  ["(d) abort trap (maple_q_integ_drop) strips the _land links", 'maple_q_integ_new "$(git rev-parse HEAD)" >/dev/null 2>&1; [ -e "$MAPLE_Q_INTEG" ] || exit 90; if maple_verify_no_links "$MAPLE_Q_INTEG" 2>/dev/null; then exit 92; fi; maple_q_integ_drop'],
  ["(e) SIGTERM mid-land runs the trap and strips the links", 'trap "maple_q_integ_drop" EXIT INT TERM; maple_q_integ_new "$(git rev-parse HEAD)" >/dev/null 2>&1; [ -e "$MAPLE_Q_INTEG" ] || exit 90; if maple_verify_no_links "$MAPLE_Q_INTEG" 2>/dev/null; then exit 92; fi; kill -TERM $$; sleep 2'],
  ["(f) stale _land from an aborted run is self-healed by the next land", 'maple_q_integ_new "$(git rev-parse HEAD)" >/dev/null 2>&1; MAPLE_Q_INTEG=""; maple_q_integ_new "$(git rev-parse HEAD)" >/dev/null 2>&1 || exit 91; maple_q_integ_drop'],
]) {
  const sb = mkdtempSync(join(tmpdir(), "maple-land-abort-"));
  try {
    const repo = landScenario(sb);
    const r = landBash(repo, body);
    check(`${label}: main node_modules + root files survive`, nmIntact(repo), `exit ${r.status}; ${String(r.stderr).trim().split("\n").slice(-2).join(" | ")}`);
    check(`${label}: _land is gone`, !existsSync(join(repo, ".worktrees", "_land")) || readdirSync(join(repo, ".worktrees", "_land")).length === 0);
  } finally {
    rmSync(sb, { recursive: true, force: true });
  }
}

if (failed > 0) {
  console.error(`${failed} assertion(s) FAILED`);
  process.exit(1);
}
console.log("junction-safety: all assertions passed.");
