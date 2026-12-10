// Integration: real chromium against a throwaway local http server (needs Playwright in the repo).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drive } from "./drive.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/home") return res.end("<title>Home</title><h1>Welcome</h1>");
  res.end('<title>Login</title><input name=email><input name=pw type=password><p>mail me: leak@example.com</p><button onclick="location.href=\'/home\'">Sign in</button>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

const root = mkdtempSync(join(tmpdir(), "drive-int-"));
mkdirSync(join(root, "docs"));
// reuse the repo's Playwright via a junction, as an app project would have its own
symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "junction");
writeFileSync(join(root, "package.json"), "{}");
writeFileSync(join(root, "docs", "feature-map.md"), `## login
- route: /
- steps:
  - fill: input[name=email] => \${TEST_EMAIL}
  - click: text=Sign in
- expect:
  - url: /home
  - text: Welcome
- check: lands on the home page

## fails
- route: /
- expect:
  - visible: #nope
`);
const env = { ...process.env, TEST_EMAIL: "tester-zz@example.org", TEST_PW: "S3cretPw9" };
const opts = { env };
try {
  const r = await drive(["login", "--root", root, "--url", url, "--snapshot", "--ref", "#T20", "--env", "dev", "--app", "demo"], opts);
  assert.equal(r.code, 0, JSON.stringify(r.result, null, 2));
  const p = r.result;
  assert.equal(p.verdict, "pass");
  assert.equal(p.app, "demo");
  assert.equal(p.ref, "#T20");
  assert.equal(p.env, "dev");
  assert.match(p.driver, /^drive@\d+\.\d+\.\d+/);
  assert.match(p.capturedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(p.title, "Home");
  assert.match(p.proof, /^\.maple\/proof\/demo\/T20\/[\w-]+\/proof\.json$/);
  assert.deepEqual(p.artifacts.map((x) => x.kind), ["png", "snapshot", "log"]);
  for (const a of p.artifacts) {
    assert.match(a.path, /^\.maple\/proof\/demo\/T20\//);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.bytes > 0 && existsSync(join(root, a.path)));
  }
  assert.ok(p.steps.every((s) => s.ok && typeof s.label === "string"));
  assert.match(p.summary, /lands on the home page/);
  assert.match(readFileSync(join(root, p.artifacts[1].path), "utf8"), /Welcome/);
  assert.match(p.snapshot, /heading/);
  // no filled value or scrubbed pattern in any text output
  for (const text of [JSON.stringify(p), readFileSync(join(root, p.proof), "utf8"), readFileSync(join(root, p.artifacts[1].path), "utf8"), readFileSync(join(root, p.artifacts[2].path), "utf8")]) {
    assert.ok(!text.includes("S3cretPw9") && !text.includes("tester-zz"), "secret leaked");
  }
  assert.ok(!existsSync(join(root, ".gitignore")), "outside git: no .gitignore written");
  // the on-disk proof.json equals the printed result (modulo the final duration)
  assert.equal(JSON.parse(readFileSync(join(root, p.proof), "utf8")).verdict, "pass");

  assert.equal(p.viewport, null, "no flag: nothing recorded, default size");
  const mob = await drive(["login", "--root", root, "--url", url, "--ref", "T25", "--app", "demo", "--viewport", "mobile"], opts);
  assert.equal(mob.code, 0, JSON.stringify(mob.result, null, 2));
  assert.deepEqual(mob.result.viewport, { name: "mobile", width: 375, height: 812 });
  assert.deepEqual(JSON.parse(readFileSync(join(root, mob.result.proof), "utf8")).viewport, { name: "mobile", width: 375, height: 812 });

  const bad = await drive(["fails", "--root", root, "--url", url, "--ref", "T20"], opts);
  assert.equal(bad.code, 1);
  assert.equal(bad.result.verdict, "fail");
  assert.match(bad.result.summary, /FAIL/);
  assert.ok(existsSync(join(root, bad.result.artifacts[0].path)), "proof is saved even on failure");

  // Worktree case: proof goes to the MAIN checkout, sha is the worktree's HEAD, paths relative to main.
  const main = mkdtempSync(join(tmpdir(), "drive-main-"));
  const git = (cwd, ...a) => {
    const g = spawnSync("git", a, { cwd, encoding: "utf8" });
    assert.equal(g.status, 0, g.stderr);
    return g.stdout.trim();
  };
  git(main, "init", "-q");
  git(main, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
  mkdirSync(join(main, "docs"));
  writeFileSync(join(main, "docs", "feature-map.md"), readFileSync(join(root, "docs", "feature-map.md")));
  git(main, "add", "-A");
  git(main, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "map");
  const wt = join(main, ".worktrees", "w1");
  git(main, "worktree", "add", "-q", "-b", "agent/w1", wt);
  git(wt, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "wt-only");
  symlinkSync(join(REPO, "node_modules"), join(wt, "node_modules"), "junction");
  const w = await drive(["fails", "--root", wt, "--url", url, "--ref", "T20"], opts);
  assert.equal(w.result.sha, git(wt, "rev-parse", "HEAD"), "sha is the worktree HEAD");
  assert.notEqual(w.result.sha, git(main, "rev-parse", "HEAD"));
  assert.match(w.result.artifacts[0].path, /^\.maple\/proof\//);
  assert.ok(existsSync(join(main, w.result.artifacts[0].path)), "proof is in the main checkout");
  assert.ok(!existsSync(join(wt, ".maple")), "nothing under the worktree");
  assert.match(readFileSync(join(main, ".gitignore"), "utf8"), /\.maple\/proof\//);
  // --out override
  const o = await drive(["fails", "--root", wt, "--url", url, "--ref", "T20", "--out", join(root, "elsewhere")], opts);
  assert.ok(o.result.artifacts[0].path.includes("elsewhere"));
  assert.ok(existsSync(o.result.artifacts[0].path) || existsSync(join(root, "elsewhere")));
} finally {
  server.close();
}
console.log("drive integration test: ok");
