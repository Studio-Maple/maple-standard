// Guard: the pre-deploy gate (D060), enforced inside the D065 dispatcher.
//
//  1. Deploy commands are BLOCKED unless a valid predeploy stamp exists for HEAD (stamp for this exact
//     sha, not expired, config + allowlist hashes unchanged, tracked tree clean, no unscanned live-deploy
//     debt). An allowed deploy is appended to the deploy ledger (which later blocks the NEXT deploy until
//     a clean live scan covers it). "Deploy command" = the BASELINE patterns below (wrangler deploy /
//     pages deploy, supabase db push / functions deploy, terraform apply, vercel --prod) PLUS whatever
//     predeploy.deployGuard.patterns adds — config can only add, never empty the baseline (an explicitly
//     empty `patterns` is a config error) — PLUS a `git push` whose destination ref is the configured
//     repo.prodBranch (only when it differs from the landing branch, so single-branch repos are untouched).
//  2. The gate's own state (stamps, ledger, live-scan records, the emergency override) cannot be written
//     by tool commands — a stamp is only ever produced by the gate runner.
//  3. Editing the allowlist or maple.config.json forces an `ask` (owner approval).
//  4. FAST LANE (opt-in, predeploy.fastLane): a commit whose diff from the last fully stamped commit is provably
//     low-risk may deploy on a permit BEFORE its heavy + predeploy run. That records one fast-lane debt; while it is
//     open every other deploy is refused except a fully stamped commit containing it, or a rollback to its base.
//     The decision lives in scripts/predeploy/fastlane.mjs (verifyDeploy); its state sits under maple/predeploy too.
//     With predeploy.fastLane.targets the lane is per deploy target (a pattern's `target`, see deployTarget): each target has its
//     own mode, permit and debt, so a staging debt never blocks (or vouches for) a production deploy.
//
// No bypass flag. The only override is the owner's interactive emergency override (needs a TTY and a typed
// phrase; default off; logged). Fails open only on malformed hook input; a missing/invalid stamp, and an
// internal error on a deploy-shaped command, fail CLOSED.
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gitInfo, inspectableArgs, isDataOnly, parseShell } from "./shell.mjs";
import { emergencyHit, emergencyShaped, shellExceptionHit, toTargets } from "./gate-exceptions.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PD = join(HERE, "..", "..", "scripts", "predeploy");

/** Built-in deploy commands. Config adds to these; it can never remove or shadow them. */
export const BASELINE_PATTERNS = [
  { id: "wrangler-deploy", description: "wrangler deploy / pages deploy / publish", regex: "\\bwrangler\\b(?:\\s+\\S+)*?\\s+(?:pages\\s+)?(?:deploy|publish)\\b" },
  { id: "supabase-db-push", description: "supabase db push", regex: "\\bsupabase\\b(?:\\s+\\S+)*?\\s+db\\s+push\\b" },
  { id: "supabase-functions-deploy", description: "supabase functions deploy", regex: "\\bsupabase\\b(?:\\s+\\S+)*?\\s+functions\\s+deploy\\b" },
  { id: "terraform-apply", description: "terraform / tofu apply", regex: "\\b(?:terraform|tofu)\\b(?:\\s+-\\S+)*\\s+apply\\b" },
  { id: "vercel-prod", description: "vercel --prod / vercel deploy --prod", regex: "\\bvercel\\b(?=.*\\s--prod(?:uction)?\\b)" },
];

/** Loose shape used ONLY to decide whether an internal failure must fail closed. */
export const DEPLOY_SHAPED = /(^|[\s/\\])(deploy[\w.-]*|terraform\s+apply|tofu\s+apply|db\s+push|functions\s+deploy|wrangler|vercel\b.*--prod)\b/i;

const READ_ONLY_VERBS = new Set([
  "grep", "egrep", "rg", "cat", "sed", "awk", "head", "tail", "ls", "dir", "type", "less", "more", "wc", "diff", "code", "vim", "nano",
  "get-content", "select-string", "gc", "sls", "findstr", "man", "help", "which", "where", "test", "[",
]);

export function effectivePatterns(configured) {
  return [...BASELINE_PATTERNS, ...(Array.isArray(configured) ? configured : [])];
}

/** Text of a segment a deploy pattern is matched against: verb + inspectable args (messages dropped). */
function segText(seg) {
  return [seg.verb, ...inspectableArgs(seg).map((w) => w.text)].join(" ");
}

/** @returns the first pattern that matches an EXECUTING segment, else null. `$(...)` / backtick bodies are segments too. */
export function matchDeploy(command, patterns, shell = "bash") {
  for (const seg of parseShell(command, shell)) {
    if (isDataOnly(seg) || READ_ONLY_VERBS.has(seg.verb)) continue;
    const isGit = seg.verb === "git";
    const text = segText(seg);
    for (const p of patterns) {
      if (isGit && !/git/i.test(p.regex)) continue; // git subcommands are not deploys unless the pattern says so
      let re;
      try { re = new RegExp(p.regex, "i"); } catch { continue; }
      if (re.test(text)) return p;
    }
  }
  return null;
}

/**
 * Which deploy target a deploy command goes to (the fast lane's per-target modes and debts key on it). Reuses the deploy patterns:
 * an extra pattern in `predeploy.deployGuard.patterns` may carry `target: "<name>"`. Per executing segment, the configured
 * patterns that match it decide: if they all name the same target, that is the segment's target (a labeled pattern refines the
 * unlabeled built-in match of the same segment, e.g. `wrangler deploy --env staging`). Anything else is "production": a
 * built-in-only match, an unlabeled configured pattern, labels that disagree. The command is non-production only when EVERY
 * deploy segment resolves to the same non-production target, so `wrangler deploy --env staging && wrangler deploy` is production.
 * A deploy nobody labeled is production, the strictest lane: the target never defaults to something weaker.
 */
export function deployTarget(command, patterns, shell = "bash") {
  const targets = new Set();
  for (const seg of parseShell(command, shell)) {
    if (isDataOnly(seg) || READ_ONLY_VERBS.has(seg.verb)) continue;
    const isGit = seg.verb === "git";
    const text = segText(seg);
    const hits = patterns.filter((p) => {
      if (isGit && !/git/i.test(p.regex)) return false;
      try { return new RegExp(p.regex, "i").test(text); } catch { return false; }
    });
    if (!hits.length) continue;
    const labels = new Set(hits.filter((p) => !BASELINE_PATTERNS.includes(p)).map((p) => p.target || "production"));
    targets.add(labels.size === 1 ? [...labels][0] : "production");
  }
  return targets.size === 1 ? [...targets][0] : "production";
}

// D066 adds the promotion inputs: heavy-pass stamps, heavy-run reports, the gate-debt ledger, the gate tier's
// tree-bound pass stamps. All are written only by the gate runner's own processes, never by an agent's tool call.
const STATE_RE = /maple[\\/]predeploy[\\/]?(stamps|emergency|live-scans|deploys|reports)?|maple[\\/]heavy-(pass|runs)|gate-debt\.jsonl|ci-gate-pass|emergency\.json|deploys\.jsonl/i;
const STATE_WRITE_RE = /maple[\\/](predeploy|heavy-pass|heavy-runs)|gate-debt\.jsonl|ci-gate-pass/i;
// `gate-cli stamp|pay` is how a green heavy run records itself; ci-local.sh calls it from inside the heavy tier,
// which this hook never sees. An agent invoking it directly would mint a stamp without the run.
const GATE_CLI_WRITE_RE = /gate-cli(\.mjs)?["']?\s+["']?(stamp|pay)\b/i;
// D073: `gate-cli attest` is the second, VERIFIED path to a heavy / predeploy stamp (an OfficeCI job re-checked against the
// coordinator). It stays allowed, but not with the coordinator redirected by an inline OFFICECI_URL / OFFICECI_TOKEN.
// `gate-cli carry` (opt-in gate.heavyCarryOver) is allowed on purpose: it writes a via=carry record that NO reader trusts
// as written - verifyPromotion / the fast lane re-derive it from git objects in their own process (heavy-carry.mjs). A
// hand-written heavy-pass record, carry or not, stays denied by the state-path rules above.
const GATE_CLI_ATTEST_RE =/gate-cli(\.mjs)?["']?\s+["']?attest\b/i;
const OFFICECI_OVERRIDE_RE = /\bOFFICECI_(URL|TOKEN)\b/i;
const PURE_READ_VERBS = new Set(["cat", "ls", "dir", "type", "head", "tail", "grep", "egrep", "rg", "get-content", "select-string", "gc", "sls", "wc", "findstr"]);

/**
 * `node <plugin>/scripts/predeploy/run.mjs prune|doctor [--all] [--json] [--dry-run] [--pull] [--root DIR]` (D068): the one sanctioned
 * way for an agent to touch maple/predeploy. prune deletes only the disposable run workspaces (runs/) and doctor only reads, and
 * neither can reach stamps/, reports/, live-scans/, deploys.jsonl or emergency.* (run.mjs resolves the paths itself; --root only
 * locates the project). A redirect, an unknown flag or a chained second command is not exempt: each segment is judged on its own.
 */
const MAINTENANCE_FLAGS = new Set(["--all", "--json", "--dry-run", "--pull"]);
export function isRunWorkspaceMaintenance(seg) {
  if (!/^node(js)?(\.exe)?$/i.test(seg.verb) || seg.words.some((w) => w.redir || w.sub)) return false;
  const a = seg.args.map((w) => w.text);
  let script = a.findIndex((t) => !t.startsWith("-"));
  // the launcher form (live plugin updates): `node <plugin>/hooks/run-latest.mjs scripts/predeploy/run.mjs ...`
  if (script >= 0 && /(^|[\\/])hooks[\\/]run-latest\.mjs$/i.test(a[script])) script++;
  if (script < 0 || script >= a.length || !/(^|[\\/])scripts[\\/]predeploy[\\/]run\.mjs$/i.test(a[script])) return false;
  const [sub, ...rest] = a.slice(script + 1);
  if (sub !== "prune" && sub !== "doctor") return false;
  for (let n = 0; n < rest.length; n++) {
    if (rest[n] === "--root" && n + 1 < rest.length) { n++; continue; }
    if (!MAINTENANCE_FLAGS.has(rest[n])) return false;
  }
  return true;
}

export function touchesGateState(command, shell = "bash") {
  // A reader is exempt only when it neither redirects (`>`), edits in place, nor pipes into a writer.
  return parseShell(command, shell).some((seg) => {
    if (isRunWorkspaceMaintenance(seg)) return false;
    const words = inspectableArgs(seg, { includeRedir: true });
    if (!words.some((w) => STATE_RE.test(w.text)) && !STATE_RE.test(seg.verb)) return false;
    const g = gitInfo(seg);
    const pureRead = PURE_READ_VERBS.has(seg.verb) || (g && ["log", "show", "status", "diff"].includes(g.sub));
    const writes = seg.words.some((w) => w.redir) || (seg.verb === "sed" && seg.args.some((a) => /^-[A-Za-z]*i/.test(a.text)));
    return !(pureRead && !writes);
  });
}

/** Destination ref(s) of a `git push` segment; "*" = pushes every branch (--all/--mirror); null = not a push. */
export function pushDestinations(seg, currentBranch) {
  const g = gitInfo(seg);
  if (!g || g.sub !== "push") return null;
  const valueFlags = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
  const pos = [];
  const a = inspectableArgs(seg).filter((w) => g.args.includes(w));
  for (let n = 0; n < a.length; n++) {
    const t = a[n].text;
    if (t === "--all" || t === "--mirror") return ["*"];
    if (valueFlags.has(t)) { n++; continue; }
    if (t.startsWith("-")) continue;
    pos.push(t);
  }
  const specs = pos.slice(1); // pos[0] is the remote
  if (specs.length === 0) return [currentBranch()];
  return specs.map((s) => {
    const spec = s.replace(/^\+/, "");
    const dst = spec.includes(":") ? spec.slice(spec.lastIndexOf(":") + 1) : spec;
    const ref = dst.replace(/^refs\/heads\//, "");
    return ref === "HEAD" ? currentBranch() : ref;
  });
}

function prodPushHit(ctx, root, cfg, pd) {
  const prod = cfg?.repo?.prodBranch;
  const landing = cfg?.repo?.devBranch || "main";
  if (!prod || prod === landing || !pd) return null;
  for (const seg of ctx.segments()) {
    const g = gitInfo(seg);
    if (!g || g.sub !== "push") continue;
    const dir = g.dir ? resolve(seg.cd || ctx.cwd, g.dir) : seg.cd || ctx.cwd;
    let branch;
    const currentBranch = () => {
      if (branch === undefined) {
        const r = spawnSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8", windowsHide: true });
        branch = r.status === 0 ? r.stdout.trim() : "";
      }
      return branch;
    };
    const dests = pushDestinations(seg, currentBranch) || [];
    if (dests.includes("*") || dests.includes(prod)) {
      return { id: "prod-branch-push", description: `git push to the production branch "${prod}"` };
    }
  }
  return null;
}

/**
 * Whether a matched deploy counts as a deploy in the ledger (which is what creates live-scan debt). A push to the
 * production branch is verified like any deploy, but when the project says it deploys nothing by itself
 * (`predeploy.deployGuard.prodPushIsDeploy: false`, e.g. every target is direct-upload with no git integration) it is
 * not recorded: the real deploy command is. Default true: every other project keeps today's behaviour.
 */
export function recordsDeploy(hit, pd) {
  return !(hit?.id === "prod-branch-push" && pd?.deployGuard?.prodPushIsDeploy === false);
}

const EMERGENCY_DENIED = "BLOCKED (predeploy-guard): emergency.mjs is the owner's emergency override (an unscanned deploy). It is owner-only: run it yourself in a terminal; an agent never invokes it.";

/** The exception files (repo-relative, `/` separators) and the owner-approval message each one carries. Same order the Write/Edit path always used. */
function exceptionFiles(pd) {
  const norm = (v) => String(v).replace(/\\/g, "/");
  const allow = (rel) => `Owner approval needed: ${rel} defines the pre-deploy gate's exceptions/configuration. Allowlist entries need a reason, an owner and an expiry — confirm this change is reviewed.`;
  const list = [];
  const dec = norm(pd.decisions);
  list.push({ rel: dec, msg: `Owner approval needed: ${dec} holds PERMANENT decision-backed exceptions. Essentials only — each entry needs an existing D###, a "cannot be fixed" reason and a fresh review date. If it can be fixed, fix it instead.` });
  if (pd.imageDebt) {
    const f = norm(pd.imageDebt.file);
    list.push({ rel: f, msg: `Owner approval needed: ${f} is the dated third-party image debt ledger. Snapshots are written only by \`run.mjs --rebaseline-image-debt\` (a reviewable diff); due dates are never extended, and our own images can never be listed.` });
  }
  list.push({ rel: norm(pd.allowlist), msg: allow(norm(pd.allowlist)) }, { rel: "maple.config.json", msg: allow("maple.config.json") });
  return list;
}

function stateWriteDenied() {
  return "BLOCKED (predeploy-guard): the gate's state (stamps, deploy ledger, live-scan records, emergency override) is written only by the gate runner.";
}

export async function check(ctx) {
  const { tool, input } = ctx;
  const isShell = tool === "Bash" || tool === "PowerShell";
  // The owner-only emergency override is never run by a tool call, whatever the project config says.
  if (isShell && ctx.command && emergencyHit(ctx)) return { deny: EMERGENCY_DENIED };
  const { root, cfg, invalid } = ctx.config();
  if (!root) return undefined;
  if (invalid) {
    // maple.config.json exists but does not parse: fail CLOSED on deploy-shaped commands.
    if (isShell && DEPLOY_SHAPED.test(ctx.command) && ctx.segments().some((s) => !READ_ONLY_VERBS.has(s.verb) && !isDataOnly(s) && s.verb !== "git")) {
      return { deny: "BLOCKED (predeploy-guard): maple.config.json is not valid JSON, so the deploy guard cannot read its patterns; deploy-shaped commands are refused until it parses." };
    }
    return undefined;
  }
  const { normalize } = await import(pathToFileURL(join(PD, "config.mjs")).href);
  const pd = normalize(cfg);
  if (!pd || pd.enabled === false) return undefined;

  if (/^(Write|Edit|MultiEdit)$/.test(tool)) {
    const file = input.file_path || input.path || "";
    if (!file) return undefined;
    const abs = resolve(ctx.cwd, file);
    if (STATE_RE.test(abs) && STATE_WRITE_RE.test(abs)) return { deny: stateWriteDenied() };
    const rel = relative(root, abs).split(sep).join("/");
    const hit = exceptionFiles(pd).find((t) => t.rel === rel);
    return hit ? { ask: hit.msg } : undefined;
  }

  if (!isShell || !ctx.command) return undefined;
  // A shell write to an exception file asks (like the Write/Edit tools above) but never short-circuits the deploy checks.
  const hit = shellExceptionHit(ctx, toTargets(exceptionFiles(pd), root));
  const res = await shellDeployChecks(ctx, root, cfg, pd);
  if (!hit || res?.deny) return res;
  return { ...res, ask: `${hit.msg} A shell command that writes it was detected: exceptions need the owner's eyes before they are written.` };
}

async function shellDeployChecks(ctx, root, cfg, pd) {
  if (touchesGateState(ctx.command, ctx.shell)) {
    return { deny: "BLOCKED (predeploy-guard): this command touches the gate's state (maple/predeploy, heavy stamps, gate debt, pass stamps). It is written only by the gate runner / the owner's interactive override." };
  }
  if (GATE_CLI_WRITE_RE.test(ctx.command)) {
    return { deny: "BLOCKED (predeploy-guard): heavy stamps and debt payments are recorded only by a green heavy run (`pnpm ci:heavy`) or a verified `gate-cli attest --officeci-job` (D073), never by calling gate-cli stamp/pay directly." };
  }
  if (GATE_CLI_ATTEST_RE.test(ctx.command) && OFFICECI_OVERRIDE_RE.test(ctx.command)) {
    return { deny: "BLOCKED (predeploy-guard): `gate-cli attest` reads the coordinator URL and token from the environment / Credential Manager; setting OFFICECI_URL or OFFICECI_TOKEN inline would point it at a fake coordinator (D073)." };
  }

  const patterns = effectivePatterns(pd.deployGuard?.patterns);
  const pushHit = prodPushHit(ctx, root, cfg, pd);
  const hit = matchDeploy(ctx.command, patterns, ctx.shell) || pushHit;
  if (!hit) return undefined;
  // A push to the production branch in the same command makes the whole command production, whatever else it deploys.
  const target = pushHit ? "production" : deployTarget(ctx.command, patterns, ctx.shell);

  const { appendLedger } = await import(pathToFileURL(join(PD, "state.mjs")).href);
  const { verifyDeploy, applyDeploy } = await import(pathToFileURL(join(PD, "fastlane.mjs")).href);
  const v = verifyDeploy(root, { target });
  if (!v.ok) {
    return {
      deny:
        `BLOCKED (predeploy-guard): deploy command "${hit.id}"${hit.description ? " (" + hit.description + ")" : ""} refused — ${v.reason}.\n` +
        `  Run /predeploy-gate (node "<plugin>/scripts/predeploy/run.mjs") on a clean tree at the commit you intend to deploy; it must finish with STAMP ISSUED.\n` +
        `  There is no bypass flag. The owner's emergency override is documented in docs/predeploy-gate.md (default off).`,
    };
  }
  // Fast lane (deploy first, enforce after): the debt is recorded BEFORE the deploy runs; if it cannot be, no deploy.
  try { applyDeploy(root, v); } catch (e) {
    return { deny: `BLOCKED (predeploy-guard): the fast-lane ledger could not be written (${e.message}); a deploy ahead of its verification is never allowed unrecorded.` };
  }
  try {
    if (recordsDeploy(hit, pd)) appendLedger(root, { sha: v.sha, patternId: hit.id, lane: v.lane, command: ctx.command.slice(0, 200).replace(/(token|secret|password|key)[=:\s]+\S+/gi, "$1=<redacted>"), emergency: Boolean(v.emergency) });
  } catch { /* ledger failure must not wedge a legitimately stamped deploy */ }
  if (v.emergency) return { warn: `WARNING (predeploy-guard): EMERGENCY OVERRIDE in effect — ${v.reason}` };
  if (v.lane === "fast" || v.lane === "rollback") return { warn: `WARNING (predeploy-guard): ${v.reason}. Status: node "<plugin>/scripts/predeploy/fastlane-cli.mjs" status` };
  return undefined;
}

/** Used by the dispatcher on internal error/deadline: deny only when the command LOOKS like a deploy. */
export function failClosed(ctx, why) {
  if ((ctx.tool === "Bash" || ctx.tool === "PowerShell") && DEPLOY_SHAPED.test(ctx.command)) {
    return { deny: `BLOCKED (predeploy-guard): ${why} while checking a deploy-shaped command. Failing closed.` };
  }
  if ((ctx.tool === "Bash" || ctx.tool === "PowerShell") && emergencyShaped(ctx.command)) {
    return { deny: `BLOCKED (predeploy-guard): ${why} while checking a command that names the emergency override. Failing closed.` };
  }
  return undefined;
}
