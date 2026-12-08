// Guard: AWS log reads that are billed per event (D065 dispatcher; decision logged in docs/decisions.md).
//
// Incident (2026-12-06, a consuming project): AI sessions ran log searches over a KMS-encrypted CloudTrail log.
// Every KMS decrypt became a billed data event in a paid trail - millions of events, a three-figure bill. The
// rule is now enforced for every Claude session in every project: these calls need the owner's approval.
//
// Verdict is `ask` (the owner's native approval prompt, same channel deploy-guard uses), never a deny and never
// a text tag an agent could type. Always on: no config key. Fail-open: any parser error means "allowed" (the
// dispatcher turns a thrown error into a warning), consistent with the other non-deploy guards.
//
// Asked about:
//   aws logs start-query | filter-log-events            any log group (Insights / filter scans are billed)
//   aws logs get-log-events | tail                      when an argument (the log group) contains "cloudtrail"
//   aws cloudtrail lookup-events
//   aws athena start-query-execution                    when any argument (query string, database) mentions "cloudtrail"
// Seen through: global flags in any position (`aws --profile x --region y logs ...`, `--flag=value` and
// `--flag value`), quotes, `&&` / `;` / pipes / `$(...)`, `bash -c '...'`, `eval`, PowerShell (`& aws`, `aws.exe`,
// `pwsh -Command`, `-EncodedCommand`, `iex`, `Start-Process`), `xargs aws ...`. Commands that merely MENTION these
// (echo, grep, git commit -m) are different verbs / data-only words and are never matched.
//
// Not covered (see docs): a log group hidden in a variable or a --cli-input-json file, and aws invoked through
// a language SDK or script file.
import { isDataOnly, parseShell } from "./shell.mjs";

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "pwsh", "powershell", "cmd"]);
const PS_CMD_FLAGS = /^(-c|-command|-encodedcommand|-ec|-e|\/c)$/i; // pwsh / powershell / cmd
const SH_CMD_FLAGS = /^-[a-z]*c$/; // bash -c, -lc, -ec
const EVAL_VERBS = new Set(["eval", "invoke-expression", "iex"]);
const PASSTHROUGH = new Set(["xargs", "watch", "start-process", "start", "saps"]);
const MAX_DEPTH = 4;

// aws global options that take a value in the next word (the `--flag=value` form needs no entry).
const GLOBAL_VALUE_FLAGS = new Set([
  "--profile", "--region", "--endpoint-url", "--output", "--query", "--ca-bundle", "--color",
  "--cli-read-timeout", "--cli-connect-timeout", "--cli-binary-format", "--cli-input-json", "--cli-input-yaml",
]);

const MESSAGE =
  "BLOCKED (aws-log-cost-guard): billed per event (KMS-encrypted CloudTrail logs turn each read into a paid data event) — ask the PM / owner first.";

const mentionsCloudtrail = (words) => words.some((w) => /cloudtrail/i.test(w.text));

/** Split an `aws` segment's args into [service, command, restArgs], skipping global flags in any position. */
function awsShape(args) {
  const pos = [];
  let restFrom = args.length;
  for (let n = 0; n < args.length; n++) {
    const t = args[n].text;
    if (t.startsWith("-")) {
      if (!t.includes("=") && GLOBAL_VALUE_FLAGS.has(t.toLowerCase())) n++;
      continue;
    }
    pos.push(t.toLowerCase());
    if (pos.length === 2) { restFrom = n + 1; break; }
  }
  return { service: pos[0] ?? "", command: pos[1] ?? "", rest: args.slice(restFrom), all: args };
}

/** The matched-pattern label for one aws invocation, or null. */
function matchAws(args) {
  const { service, command, rest, all } = awsShape(args);
  if (service === "logs") {
    if (command === "start-query" || command === "filter-log-events") return `aws logs ${command}`;
    if ((command === "get-log-events" || command === "tail") && mentionsCloudtrail(all)) return `aws logs ${command} on a log group containing "cloudtrail"`;
  }
  if (service === "cloudtrail" && command === "lookup-events") return "aws cloudtrail lookup-events";
  if (service === "athena" && command === "start-query-execution" && mentionsCloudtrail(rest.length ? rest : all)) return 'aws athena start-query-execution mentioning "cloudtrail"';
  return null;
}

function decodeEncoded(text) {
  if (!/^[A-Za-z0-9+/=]{8,}$/.test(text)) return "";
  try { return Buffer.from(text, "base64").toString("utf16le"); } catch { return ""; }
}

function scan(segments, shell, depth) {
  for (const seg of segments) {
    if (isDataOnly(seg)) continue;
    if (seg.verb === "aws") {
      const hit = matchAws(seg.args);
      if (hit) return hit;
      continue;
    }
    if (depth >= MAX_DEPTH) continue;
    let inner = "";
    let innerShell = shell;
    if (SHELLS.has(seg.verb)) {
      innerShell = /^(pwsh|powershell|cmd)$/.test(seg.verb) ? "powershell" : "bash";
      const i = seg.args.findIndex((w) => (innerShell === "powershell" ? PS_CMD_FLAGS : SH_CMD_FLAGS).test(w.text));
      if (i >= 0) {
        const rest = seg.args.slice(i + 1).map((w) => w.text);
        inner = /^-(encodedcommand|ec|e)$/i.test(seg.args[i].text) ? decodeEncoded(rest[0] ?? "") : rest.join(" ");
      }
    } else if (EVAL_VERBS.has(seg.verb)) {
      inner = seg.args.map((w) => w.text).join(" ");
      if (seg.verb !== "eval") innerShell = "powershell";
    } else if (PASSTHROUGH.has(seg.verb)) {
      inner = seg.args.map((w) => w.text).join(" ");
    }
    if (inner) {
      const hit = scan(parseShell(inner, innerShell), innerShell, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function check(ctx) {
  if (!ctx.command) return undefined;
  const hit = scan(ctx.segments(), ctx.shell, 0);
  return hit ? { ask: `${MESSAGE}\nMatched: ${hit}` } : undefined;
}
