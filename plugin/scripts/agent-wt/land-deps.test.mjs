#!/usr/bin/env node
/**
 * land-deps.test.mjs - #T24: the land worktree must not get a linked node_modules in a pnpm
 * workspace (pnpm rejects it), must keep the link elsewhere, and a failed install is fatal.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const posix = (p) => p.replaceAll("\\", "/");
const bash = (script, args) => spawnSync("bash", ["-c", script, "x", ...args], { encoding: "utf8" });
if (bash("echo ok", []).status !== 0) {
  console.log("SKIP: bash not on PATH.");
  process.exit(0);
}

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
  if (!ok) failed++;
};

const sb = mkdtempSync(join(tmpdir(), "land-deps-"));
function project(name, { workspace, cfg }) {
  const repo = join(sb, name);
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  writeFileSync(join(repo, "node_modules", "marker"), "x");
  if (workspace) writeFileSync(join(repo, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n");
  writeFileSync(join(repo, "maple.config.json"), JSON.stringify({ worktrees: cfg }));
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const wt = join(sb, `${name}-wt`);
  mkdirSync(wt);
  if (workspace) writeFileSync(join(wt, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n");
  return { repo, wt };
}

// Runs maple_prepare_land_deps with the lib sourced against `repo`; prints the mode first.
const RUN = `set -uo pipefail; cd "$1"; . "$2"; MAPLE_MAIN_ROOT="$1"; wt="$3"
printf 'mode=%s\n' "$(maple_land_deps_mode "$wt")"; maple_prepare_land_deps "$wt"; echo "rc=$?"`;
const run = (p) => bash(RUN, [posix(p.repo), posix(join(HERE, "maple-lib.sh")), posix(p.wt)]);

try {
  const ws = project("ws", { workspace: true, cfg: { landInstallCommand: "node -e \"require('fs').writeFileSync('installed','1')\"" } });
  const r1 = run(ws);
  check("pnpm workspace -> install mode", /mode=install/.test(r1.stdout), r1.stdout.trim());
  check("install command ran in the land worktree", existsSync(join(ws.wt, "installed")));
  check("no node_modules link created", !existsSync(join(ws.wt, "node_modules")));

  const plain = project("plain", { workspace: false, cfg: {} });
  const r2 = run(plain);
  check("plain project -> link mode (fast path kept)", /mode=link/.test(r2.stdout), r2.stdout.trim());
  check("plain project keeps the node_modules link", existsSync(join(plain.wt, "node_modules", "marker")));

  const forced = project("forced", { workspace: false, cfg: { landDeps: "install", landInstallCommand: "node -e \"process.exit(0)\"" } });
  check("landDeps=install forces install", /mode=install/.test(run(forced).stdout));

  const nolink = project("nolink", { workspace: true, cfg: { landDeps: "link" } });
  check("landDeps=link forces link in a workspace", /mode=link/.test(run(nolink).stdout));

  const bad = project("bad", { workspace: true, cfg: { landInstallCommand: "node -e \"process.exit(3)\"" } });
  const r3 = run(bad);
  check("failed install is fatal (no gate on missing deps)", r3.status !== 0 && !/rc=/.test(r3.stdout), `status ${r3.status}`);
} finally {
  rmSync(sb, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
