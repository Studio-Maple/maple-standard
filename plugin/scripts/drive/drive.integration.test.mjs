// Integration: real chromium against a throwaway local http server (needs Playwright in the repo).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drive } from "./drive.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/home") return res.end("<title>Home</title><h1>Welcome</h1>");
  res.end('<title>Login</title><input name=email><button onclick="location.href=\'/home\'">Sign in</button>');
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
const env = { ...process.env, TEST_EMAIL: "test@example.com" };
const opts = { env };
try {
  const r = await drive(["login", "--root", root, "--url", url, "--snapshot"], opts);
  assert.equal(r.code, 0, JSON.stringify(r.result, null, 2));
  assert.equal(r.result.ok, true);
  assert.equal(r.result.title, "Home");
  assert.ok(existsSync(r.result.proof.screenshot));
  assert.match(readFileSync(r.result.proof.snapshot, "utf8"), /Welcome/);
  assert.match(r.result.snapshot, /heading/);
  assert.deepEqual(r.result.review, ["lands on the home page"]);

  const bad = await drive(["fails", "--root", root, "--url", url, "--out", "out2"], opts);
  assert.equal(bad.code, 1);
  assert.equal(bad.result.checks[0].ok, false);
  assert.ok(existsSync(bad.result.proof.screenshot), "proof is saved even on failure");
} finally {
  server.close();
}
console.log("drive integration test: ok");
