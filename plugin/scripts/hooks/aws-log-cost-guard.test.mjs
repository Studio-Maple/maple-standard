#!/usr/bin/env node
// aws-log-cost-guard: the dispatcher must answer `ask` (owner approval) for billed AWS log reads and stay silent
// for everything else, across Bash, PowerShell and MCP shell tools.
//   node plugin/scripts/hooks/aws-log-cost-guard.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const { evaluate, planFor } = await import(pathToFileURL(join(HERE, "..", "..", "hooks", "guard.mjs")).href);

const LEAD = "BLOCKED (aws-log-cost-guard): billed per event (KMS-encrypted CloudTrail logs turn each read into a paid data event) — ask the PM / owner first.";
const b64 = (s) => Buffer.from(s, "utf16le").toString("base64");

// [name, command, expected matched-pattern regex | null, tool]
const CASES = [
  // --- positive
  ["start-query", "aws logs start-query --log-group-name /app/x --start-time 1 --end-time 2 --query-string 'fields @message'", /logs start-query/],
  ["filter-log-events", "aws logs filter-log-events --log-group-name /app/x", /filter-log-events/],
  ["filter-log-events flags first", "aws logs filter-log-events --filter-pattern ERROR --log-group-name=/app/x", /filter-log-events/],
  ["global flags, space form", "aws --profile x --region eu-west-1 logs start-query --log-group-name g", /start-query/],
  ["global flags, = form", "aws --profile=x --region=eu-west-1 logs filter-log-events", /filter-log-events/],
  ["global flag after command", "aws logs start-query --region eu-west-1 --profile p --log-group-name g", /start-query/],
  ["get-log-events cloudtrail, space", "aws logs get-log-events --log-group-name my-CloudTrail-logs --log-stream-name s", /get-log-events/],
  ["get-log-events cloudtrail, = form", "aws logs get-log-events --log-stream-name s --log-group-name=aws-cloudtrail-logs-1", /get-log-events/],
  ["get-log-events cloudtrail, quoted", "aws logs get-log-events --log-group-name \"CLOUDTRAIL/main\" --log-stream-name s", /get-log-events/],
  ["tail cloudtrail positional", "aws logs tail aws-cloudtrail-logs --follow", /tail/],
  ["tail cloudtrail with profile", "aws --profile p logs tail '/aws/CloudTrail/x' --since 1h", /tail/],
  ["cloudtrail lookup-events", "aws cloudtrail lookup-events --max-results 5", /lookup-events/],
  ["cloudtrail lookup-events, global first", "aws --region us-east-1 cloudtrail lookup-events", /lookup-events/],
  ["athena mentioning cloudtrail", "aws athena start-query-execution --query-string \"select * from cloudtrail_logs limit 5\" --work-group primary", /athena/],
  ["athena cloudtrail via database", "aws athena start-query-execution --query-string 'select 1' --query-execution-context Database=CloudTrail_db", /athena/],
  ["after &&", "cd /tmp && aws logs start-query --log-group-name g", /start-query/],
  ["after ;", "echo hi; aws logs filter-log-events --log-group-name g", /filter-log-events/],
  ["in a pipe", "aws cloudtrail lookup-events | jq .Events", /lookup-events/],
  ["pipe into it", "echo x | aws logs start-query --log-group-name g", /start-query/],
  ["in $() substitution", "ID=$(aws logs start-query --log-group-name g --query queryId --output text) && echo $ID", /start-query/],
  ["bash -c single quotes", "bash -c 'aws logs start-query --log-group-name g'", /start-query/],
  ["bash -lc nested compound", "bash -lc 'cd /x && aws cloudtrail lookup-events | head'", /lookup-events/],
  ["sh -c double quotes", "sh -c \"aws logs filter-log-events --log-group-name g\"", /filter-log-events/],
  ["eval", "eval \"aws logs start-query --log-group-name g\"", /start-query/],
  ["xargs", "echo g | xargs aws logs tail cloudtrail-x", /tail/],
  ["env prefix and timeout", "AWS_PROFILE=p timeout 60 aws logs start-query --log-group-name g", /start-query/],
  ["PowerShell plain", "aws logs start-query --log-group-name g", /start-query/, "PowerShell"],
  ["PowerShell call operator + exe", "& aws.exe logs filter-log-events --log-group-name g", /filter-log-events/, "PowerShell"],
  ["PowerShell full path exe", "& 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe' cloudtrail lookup-events", /lookup-events/, "PowerShell"],
  ["PowerShell ; chain", "$x = 1; aws logs tail /aws/cloudtrail/x", /tail/, "PowerShell"],
  ["PowerShell pwsh -Command", "pwsh -NoProfile -Command \"aws logs start-query --log-group-name g\"", /start-query/, "PowerShell"],
  ["PowerShell -EncodedCommand", `powershell -NoProfile -EncodedCommand ${b64("aws cloudtrail lookup-events")}`, /lookup-events/, "PowerShell"],
  ["PowerShell Invoke-Expression", "Invoke-Expression 'aws logs start-query --log-group-name g'", /start-query/, "PowerShell"],
  ["PowerShell Start-Process", "Start-Process aws -ArgumentList 'logs start-query --log-group-name g' -Wait", /start-query/, "PowerShell"],
  ["MCP PowerShell shell", "aws logs start-query --log-group-name g", /start-query/, "mcp__Windows-MCP__PowerShell"],
  ["MCP terminal shell", "aws cloudtrail lookup-events", /lookup-events/, "mcp__terminal__run_in_terminal"],
  // --- negative
  ["describe-log-groups", "aws logs describe-log-groups", null],
  ["describe-log-streams cloudtrail", "aws logs describe-log-streams --log-group-name cloudtrail-x", null],
  ["put-log-events", "aws logs put-log-events --log-group-name g --log-stream-name s --log-events file://e.json", null],
  ["put-retention-policy", "aws logs put-retention-policy --log-group-name g --retention-in-days 7", null],
  ["get-log-events on a normal group", "aws logs get-log-events --log-group-name /app/web --log-stream-name s", null],
  ["tail on a normal group", "aws --profile p logs tail /app/web --since 1h", null],
  ["s3 ls", "aws s3 ls s3://bucket/cloudtrail/", null],
  ["cloudtrail describe-trails", "aws cloudtrail describe-trails", null],
  ["athena on a normal table", "aws athena start-query-execution --query-string 'select 1 from orders' --work-group primary", null],
  ["echo mentioning start-query", "echo \"aws logs start-query is billed\"", null],
  ["echo mentioning lookup-events", "echo aws cloudtrail lookup-events", null],
  ["grep for the command", "grep -rn 'aws logs filter-log-events' docs/", null],
  ["git commit -m mentioning it", "git commit -m \"guard aws logs start-query and aws cloudtrail lookup-events\"", null],
  ["git commit -m with heredoc", "git commit -F - <<'EOF'\naws logs start-query\nEOF", null],
  ["bash -c echo", "bash -c 'echo aws logs start-query'", null],
  ["bash -e -c harmless", "bash -e -c 'aws s3 ls'", null],
  ["PowerShell Write-Host", "Write-Host 'aws cloudtrail lookup-events'", null, "PowerShell"],
  ["PowerShell grep-like", "Select-String -Path x.md -Pattern 'aws logs start-query'", null, "PowerShell"],
  ["empty command", "", null],
];

let failed = 0;
for (const [name, command, match, tool = "Bash"] of CASES) {
  const res = await evaluate({ tool_name: tool, cwd: process.cwd(), tool_input: { command } });
  const mine = res.ask && /aws-log-cost-guard/.test(res.ask);
  try {
    if (match) {
      assert.ok(mine, `expected ask, got ${JSON.stringify({ ask: res.ask, deny: res.deny })}`);
      assert.ok(res.ask.startsWith(LEAD), "message must start with the verbatim lead");
      assert.match(res.ask.split("\n")[1] ?? "", match, "second line names the matched pattern");
      assert.equal(res.deny, undefined, "an approval prompt, not a hard deny");
    } else {
      assert.ok(!mine, `expected no ask, got ${res.ask}`);
    }
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${name}: ${e.message}`);
  }
}

// wired into every shell tool's plan (Bash, PowerShell, MCP shells), never into non-shell tools
for (const [tool, raw] of [["Bash", "Bash"], ["PowerShell", "PowerShell"], ["PowerShell", "mcp__x__run_in_terminal"]]) {
  try {
    assert.ok(planFor(tool, true, raw).includes("aws-log-cost-guard"));
    console.log(`ok   plan includes the guard for ${raw}`);
  } catch (e) { failed++; console.error(`FAIL plan for ${raw}: ${e.message}`); }
}
try {
  assert.ok(!planFor("Write", true).includes("aws-log-cost-guard"));
  assert.ok(!planFor("Bash", false).includes("aws-log-cost-guard"));
  console.log("ok   plan excludes the guard for non-shell calls");
} catch (e) { failed++; console.error(`FAIL plan exclusion: ${e.message}`); }

// fail-open: a malformed command never throws out of the dispatcher
for (const command of ["aws logs start-query '", "aws \"", "$(((", "aws logs `"]) {
  try { await evaluate({ tool_name: "Bash", cwd: process.cwd(), tool_input: { command } }); console.log(`ok   malformed input does not throw: ${command}`); }
  catch (e) { failed++; console.error(`FAIL malformed ${command}: ${e.message}`); }
}

if (failed) { console.error(`\n${failed} aws-log-cost-guard case(s) failed`); process.exit(1); }
console.log("\naws-log-cost-guard: all cases passed");
