/**
 * run-suite.mjs - the shared test-file runner behind every plugin/scripts/<suite>/run-tests.mjs (D066).
 *
 * A suite's files split into two sets by NAME:
 *   *.test.mjs / *.test.sh              unit set: hermetic, fast. Runs in `fast` and `gate`.
 *   *.integration.test.mjs / .sh        integration set: real Docker/network/scanners or minutes of
 *                                       git/worktree work. Runs only in the `heavy` tier.
 *
 *   run-tests.mjs                 unit set
 *   run-tests.mjs --integration   integration set
 *   run-tests.mjs --all           both
 *
 * Files are plain scripts that exit non-zero on failure (the repo's standalone test style).
 *
 * PER-FILE TIMEOUT (C06): a file that hangs must not hang the gate. Each file runs under a small watchdog
 * (this module run as a script, see the main guard below) that kills the file's WHOLE process tree when the
 * timeout expires (Windows: taskkill /T /F; POSIX: SIGKILL to the process group), prints
 * "TIMEOUT: <file> ...", and exits 124. The file counts as FAILED by name, the suite goes on to the next
 * file, and the final exit code is non-zero. The failed files are listed again in the summary.
 *   Default: 300000 ms (5 min) per unit file, 900000 ms (15 min) per integration file. The slowest
 *   unit files take well under a minute; the integration set does minutes of git/worktree work.
 *   Override: env MAPLE_TEST_FILE_TIMEOUT_MS=<ms> (applies to both sets; a positive integer).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
export const DEFAULT_UNIT_TIMEOUT_MS = 300_000;
export const DEFAULT_INTEGRATION_TIMEOUT_MS = 900_000;
export const TIMEOUT_EXIT = 124;

export const isIntegration = (f) => /\.integration\.test\.(mjs|sh)$/.test(f);

/** Per-file timeout in ms: env override, else the unit / integration default. */
export function fileTimeoutMs(file, env = process.env) {
  const n = Number(env.MAPLE_TEST_FILE_TIMEOUT_MS);
  if (Number.isInteger(n) && n > 0) return n;
  return isIntegration(file) ? DEFAULT_INTEGRATION_TIMEOUT_MS : DEFAULT_UNIT_TIMEOUT_MS;
}

/** Kill `pid` and every descendant. Best effort, never throws. */
export function killTree(pid) {
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL"); // the child leads its own process group (detached)
  } catch { /* already gone */ }
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

/** Watchdog entry: node run-suite.mjs --watch <timeoutMs> <cmd> <args...>. Runs cmd, kills its tree on timeout. */
function watch([ms, cmd, ...args]) {
  const child = spawn(cmd, args, { stdio: "inherit", detached: process.platform !== "win32" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    process.stderr.write(`TIMEOUT: ${args[args.length - 1]} exceeded ${ms} ms; killing its process tree\n`);
    killTree(child.pid);
    setTimeout(() => process.exit(TIMEOUT_EXIT), 5000).unref(); // in case 'exit' never arrives
  }, Number(ms));
  child.on("error", (e) => { clearTimeout(timer); process.stderr.write(`spawn failed: ${e.message}\n`); process.exit(1); });
  child.on("exit", (code, signal) => {
    clearTimeout(timer);
    process.exit(timedOut ? TIMEOUT_EXIT : code ?? (signal ? 1 : 0));
  });
}
if (process.argv[1] && resolve(process.argv[1]) === SELF && process.argv[2] === "--watch") watch(process.argv.slice(3));

/** @returns {"unit"|"integration"|"all"} */
export function modeFromArgv(argv) {
  if (argv.includes("--all")) return "all";
  if (argv.includes("--integration")) return "integration";
  return "unit";
}

/** Runner binary for a test file: node for .mjs, Git Bash/bash for .sh. */
function launcher(file) {
  return file.endsWith(".sh") ? ["bash", [file]] : [process.execPath, [file]];
}

/**
 * @param {{dir:string, label:string, argv?:string[], extra?:string[]}} o
 *   extra: absolute paths of test files that live outside `dir` (always unit unless named integration)
 * @returns {number} process exit code
 */
export function runSuite({ dir, label, argv = process.argv.slice(2), extra = [] }) {
  const mode = modeFromArgv(argv);
  const own = readdirSync(dir).filter((f) => /\.test\.(mjs|sh)$/.test(f)).sort().map((f) => join(dir, f));
  const files = [...own, ...extra.filter((f) => existsSync(f))].filter((f) => {
    const integ = isIntegration(f);
    return mode === "all" || (mode === "integration" ? integ : !integ);
  });
  if (files.length === 0) {
    console.log(`No ${mode} test files in ${label} - nothing to run.`);
    return 0;
  }
  const failures = [];
  for (const f of files) {
    const name = f.split(/[\\/]/).slice(-2).join("/");
    console.log(`\n=== ${name} ===`);
    const [cmd, args] = launcher(f);
    const ms = fileTimeoutMs(f);
    // the watchdog enforces `ms`; the outer timeout is only a backstop should the watchdog itself die
    const r = spawnSync(process.execPath, [SELF, "--watch", String(ms), cmd, ...args], { stdio: "inherit", timeout: ms + 30_000, killSignal: "SIGKILL" });
    if (r.status !== 0) failures.push(r.status === TIMEOUT_EXIT || r.error ? `${name} (timed out after ${ms} ms)` : name);
  }
  if (failures.length > 0) {
    console.error(`\n${failures.length}/${files.length} ${label} ${mode} test file(s) FAILED:\n  ${failures.join("\n  ")}`);
    return 1;
  }
  console.log(`\nAll ${files.length} ${label} ${mode} test file(s) passed.`);
  return 0;
}
