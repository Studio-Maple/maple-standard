// Unit tests for the drive CLI: parser, URL/env helpers, and the failure paths that need no browser.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drive, ensureIgnored, proofHome } from "./drive.mjs";
import { expandEnv, fsStamp, parseFeatureMap, parseViewport, resolveBaseUrl, resolveTarget, safeRef, scrub } from "./lib.mjs";

const MAP = `# Feature map
intro prose is ignored

## login
- route: /login
- auth: .auth/user.json
- steps:
  - fill: input[name=email] => \${TEST_EMAIL}
  - click: text=Sign in
- expect:
  - url: /home
  - visible: h1
- mask:
  - .account-number
- check: heading says Welcome

## broken
- steps:
  - bogus: x
`;

const { features, errors } = parseFeatureMap(MAP);
assert.deepEqual(Object.keys(features), ["login", "broken"]);
assert.equal(features.login.route, "/login");
assert.equal(features.login.auth, ".auth/user.json");
assert.deepEqual(features.login.steps, [
  { action: "fill", arg: "input[name=email] => ${TEST_EMAIL}" },
  { action: "click", arg: "text=Sign in" },
]);
assert.deepEqual(features.login.expect, [{ kind: "url", arg: "/home" }, { kind: "visible", arg: "h1" }]);
assert.deepEqual(features.login.mask, [".account-number"]);
assert.deepEqual(features.login.check, ["heading says Welcome"]);
assert.ok(errors.some((e) => e.includes('unknown step "bogus"')));
assert.ok(errors.some((e) => e.includes('"broken" has no route')));

assert.equal(resolveBaseUrl({ url: "http://a:1/", config: { url: "http://b" } }), "http://a:1");
assert.equal(resolveBaseUrl({ config: { url: "http://b" } }), "http://b");
assert.equal(resolveBaseUrl({ config: {} }), "http://localhost:3000");
assert.equal(resolveTarget("http://h", "x"), "http://h/x");
assert.equal(resolveTarget("http://h", "https://o/y"), "https://o/y");
assert.deepEqual(expandEnv("a${X}b", { X: "1" }), { value: "a1b", missing: [] });
assert.deepEqual(expandEnv("${NOPE}", {}), { value: "", missing: ["NOPE"] });
assert.equal(safeRef("#T20"), "T20");
assert.equal(safeRef(undefined), "adhoc");
assert.equal(safeRef("rel/0.33 x"), "rel-0.33-x");
assert.equal(fsStamp("2026-12-09T10:11:12.345Z"), "2026-12-09T10-11-12-345Z");
const dirty = scrub("a.b@example.com +972 50-123-4567 eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig hunter2 id 12345", ["hunter2"]);
assert.equal(dirty, "[email] [phone] [token] [masked] id 12345");

const root = mkdtempSync(join(tmpdir(), "drive-"));
let r = await drive(["login", "--root", root]);
assert.equal(r.code, 1);
assert.match(r.result.error, /no docs\/feature-map\.md/);

mkdirSync(join(root, "docs"));
writeFileSync(join(root, "docs", "feature-map.md"), MAP);
r = await drive(["checkout", "--root", root]);
assert.equal(r.code, 1);
assert.match(r.result.error, /add a "## checkout" entry/);
assert.match(r.result.error, /Known: login, broken/);

r = await drive(["--list", "--root", root]);
assert.deepEqual(r.result.features, ["login", "broken"]);
r = await drive(["--root", root]);
assert.equal(r.code, 2);

// no playwright in the app project -> clear install message
r = await drive(["login", "--root", root]);
assert.equal(r.code, 1);
assert.match(r.result.error, /playwright is not installed/);

// unreachable app (fake playwright so the reachability check is what fails)
mkdirSync(join(root, "node_modules", "playwright"), { recursive: true });
writeFileSync(join(root, "node_modules", "playwright", "package.json"), '{"name":"playwright","main":"i.js"}');
writeFileSync(join(root, "node_modules", "playwright", "i.js"), "module.exports={chromium:{}};");
r = await drive(["login", "--root", root, "--url", "http://127.0.0.1:1"]);
assert.equal(r.code, 1);
assert.match(r.result.error, /not reachable.*never starts one/);

// --viewport parsing: presets, WxH, validation
assert.deepEqual(parseViewport("mobile"), { name: "mobile", width: 375, height: 812 });
assert.deepEqual(parseViewport("tablet"), { name: "tablet", width: 768, height: 1024 });
assert.deepEqual(parseViewport("desktop"), { name: "desktop", width: 1280, height: 720 });
assert.deepEqual(parseViewport("Mobile"), { name: "mobile", width: 375, height: 812 });
assert.deepEqual(parseViewport("390x844"), { name: "390x844", width: 390, height: 844 });
assert.deepEqual(parseViewport("390X844"), { name: "390x844", width: 390, height: 844 });
for (const badVp of [undefined, true, "", "phone", "390", "390x", "x844", "1.5x800", "-300x800", "390x844x2", "100x800", "800x100", "9999x800", "800x9999", "0x0"]) {
  assert.match(parseViewport(badVp).error, /--viewport must be/, String(badVp));
}
r = await drive(["login", "--root", root, "--viewport", "phone"]);
assert.equal(r.code, 2);
assert.match(r.result.error, /--viewport must be/);
r = await drive(["login", "--root", root, "--viewport"]);
assert.equal(r.code, 2);
r = await drive(["--list", "--root", root, "--viewport", "mobile"]);
assert.deepEqual(r.result.viewport, { name: "mobile", width: 375, height: 812 });
r = await drive(["--list", "--root", root]);
assert.equal(r.result.viewport, null, "flag absent: default behaviour, nothing recorded");
r = await drive(["login", "--root", root, "--url", "http://127.0.0.1:1", "--viewport", "320x640"]);
assert.deepEqual(r.result.viewport, { name: "320x640", width: 320, height: 640 }, "viewport is in the result even when the app is down");

// proof home: always the main checkout top level; .gitignore only there, only when git does not already ignore it
const real = (p) => realpathSync.native(p).toLowerCase();
const sh = (cwd, ...a) => {
  const g = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8" });
  assert.equal(g.status, 0, g.stderr);
  return g.stdout.trim();
};
const main = mkdtempSync(join(tmpdir(), "drive-home-"));
sh(main, "init", "-q");
sh(main, "commit", "-q", "--allow-empty", "-m", "init");
mkdirSync(join(main, "pkg", "deep"), { recursive: true });
sh(main, "worktree", "add", "-q", "-b", "agent/w", join(main, ".worktrees", "w"));
mkdirSync(join(main, ".worktrees", "w", "pkg"), { recursive: true });
const homeOf = (p) => {
  const h = proofHome(p);
  assert.equal(h.inGit, true);
  return real(h.home);
};
assert.equal(homeOf(main), real(main));
assert.equal(homeOf(join(main, "pkg", "deep")), real(main), "sub-folder resolves to the top level");
assert.equal(homeOf(join(main, ".worktrees", "w")), real(main), "worktree resolves to the main checkout");
assert.equal(homeOf(join(main, ".worktrees", "w", "pkg")), real(main), "sub-folder of a worktree resolves to the main checkout");

// separate git dir (common dir is not named .git): own top level, never the sub-folder
const sep = mkdtempSync(join(tmpdir(), "drive-sep-"));
const gitdir = join(mkdtempSync(join(tmpdir(), "drive-sepgit-")), "store");
sh(sep, "init", "-q", "--separate-git-dir", gitdir);
mkdirSync(join(sep, "sub"));
assert.equal(homeOf(join(sep, "sub")), real(sep));

// outside git: the given folder, not in git
const plain = mkdtempSync(join(tmpdir(), "drive-plain-"));
assert.deepEqual(proofHome(plain), { home: plain, inGit: false });

// ensureIgnored: appends once at the top level, nothing in a sub-folder, skips when git already ignores the path
ensureIgnored(proofHome(join(main, "pkg", "deep")).home);
ensureIgnored(proofHome(join(main, ".worktrees", "w")).home);
assert.match(readFileSync(join(main, ".gitignore"), "utf8"), /^\.maple\/proof\/$/m);
assert.equal(readFileSync(join(main, ".gitignore"), "utf8").split(".maple/proof/").length, 2, "appended once");
assert.ok(!existsSync(join(main, "pkg", ".gitignore")) && !existsSync(join(main, "pkg", "deep", ".gitignore")));
assert.ok(!existsSync(join(main, ".worktrees", "w", ".gitignore")) || !readFileSync(join(main, ".worktrees", "w", ".gitignore"), "utf8").includes(".maple"));
const pre = mkdtempSync(join(tmpdir(), "drive-pre-"));
sh(pre, "init", "-q");
writeFileSync(join(pre, ".gitignore"), "# mine\n.maple/\n");
ensureIgnored(proofHome(pre).home);
assert.equal(readFileSync(join(pre, ".gitignore"), "utf8"), "# mine\n.maple/\n", "already ignored: untouched");

console.log("drive unit tests: ok");
