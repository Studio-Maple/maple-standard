#!/usr/bin/env node
// Telegram bridge kit contract: bridge.json loading, SessionStart context, ping detection + Stop block-once, watchdog
// checks / dedupe / dry-run / token hygiene, task registration args. Fake tokens and ids only; no network, no real tasks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasPing, loadBridge, ownerChatId } from "../bridge/lib.mjs";
import { run as startRun } from "../bridge/session-start.mjs";
import { run as stopRun } from "../bridge/stop.mjs";
import { checkBacklog, checkLogin, checkProcess, run as wdRun } from "../bridge/watchdog.mjs";
import { buildArgs, taskName } from "../bridge/register-watchdog.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const TOK_A = "111:FAKE_TOKEN_A", TOK_B = "222:FAKE_TOKEN_B";
const root = mkdtempSync(join(tmpdir(), "bridge-"));
const mk = (name, cfg, token, allow) => {
  const dir = join(root, name); const state = join(dir, "state");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(dir, "bridge.json"), JSON.stringify({ name, stateDir: state, ...cfg }));
  if (token) writeFileSync(join(state, ".env"), `TELEGRAM_BOT_TOKEN=${token}\n`);
  writeFileSync(join(state, "access.json"), JSON.stringify({ allowFrom: allow }));
  return dir;
};
const relay = mk("relay", { ping: { tool: "SendMessage", to: "Boss" }, peer: "Boss", role: "pipe", ownerChatId: "5", alertVia: join(root, "cmd") }, TOK_A, ["4", "5"]);
const cmd = mk("cmd", { ping: { tool: "telegram" }, alertVia: relay }, TOK_B, ["9"]);
const line = (name, input) => JSON.stringify({ message: { role: "assistant", content: [{ type: "tool_use", name, input }] } });
const stub = (over = {}) => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, body: init?.body }); return { ok: true, status: 200, json: async () => ({ ok: true, result: { pending_update_count: 0 } }) }; };
  f.calls = calls; return { fetch: f, ...over };
};
const sends = (d) => d.fetch.calls.filter((c) => c.url.endsWith("/sendMessage"));

await t("loadBridge: null without bridge.json, parsed with", () => {
  assert.equal(loadBridge(root), null);
  assert.equal(loadBridge(relay).name, "relay");
});
await t("ownerChatId: explicit must be allowlisted; single allowlist; ambiguous -> null", () => {
  assert.equal(ownerChatId(loadBridge(relay)), "5");
  assert.equal(ownerChatId(loadBridge(cmd)), "9");
  assert.equal(ownerChatId({ stateDir: join(relay, "state") }), null);
  assert.equal(ownerChatId({ stateDir: join(relay, "state"), ownerChatId: "77" }), null);
});
await t("session-start: injects role + ping order; inert without bridge.json", () => {
  const out = startRun({ cwd: relay }, {});
  const c = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(c, /You ARE the relay bridge\. This is a sanctioned bridge with its own bot\. Your role is in \.\/CLAUDE\.md\. Follow it now\./);
  assert.match(c, /SendMessage to "Boss" with the text "bridge up/);
  assert.match(startRun({ cwd: cmd }, {}).hookSpecificOutput.additionalContext, /telegram reply tool to chat_id 9/);
  assert.equal(startRun({ cwd: root }, {}), null);
});
await t("hasPing: right tool + phrase only", () => {
  const cfgR = loadBridge(relay), cfgC = loadBridge(cmd);
  assert.equal(hasPing(line("SendMessage", { to: "Boss", message: "bridge up: x" }), cfgR), true);
  assert.equal(hasPing(line("SendMessage", { to: "Boss", message: "hello" }), cfgR), false);
  assert.equal(hasPing(line("mcp__plugin_telegram_telegram__reply", { text: "Bridge up" }), cfgR), false);
  assert.equal(hasPing(line("mcp__plugin_telegram_telegram__reply", { text: "Bridge up: ok" }), cfgC), true);
  assert.equal(hasPing("not json bridge up\n", cfgR), false);
});
await t("stop: blocks once when no ping, never when pinged / stop_hook_active / no bridge", () => {
  const tr = join(root, "tr.jsonl"); writeFileSync(tr, line("Read", { file_path: "x" }));
  const marker = join(root, "m1");
  const inp = { cwd: relay, session_id: "s1", transcript_path: tr };
  const first = stopRun(inp, {}, { marker });
  assert.equal(first.decision, "block"); assert.match(first.reason, /Bridge ping missing/);
  assert.equal(stopRun(inp, {}, { marker }), null); // once only
  assert.equal(stopRun({ ...inp, stop_hook_active: true }, {}, { marker: join(root, "m3") }), null);
  writeFileSync(tr, line("SendMessage", { to: "Boss", message: "bridge up: relay" }));
  assert.equal(stopRun(inp, {}, { marker: join(root, "m4") }), null);
  assert.equal(stopRun({ ...inp, cwd: root }, {}, { marker: join(root, "m5") }), null);
  assert.equal(stopRun({ ...inp, transcript_path: join(root, "nope") }, {}, { marker: join(root, "m6") }), null);
});
await t("hooks as processes: exit 0, JSON on stdout", () => {
  const r = spawnSync(process.execPath, [join(HERE, "..", "bridge", "session-start.mjs")], { input: JSON.stringify({ cwd: relay }), encoding: "utf8" });
  assert.equal(r.status, 0); assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /You ARE the relay bridge/);
  const s = spawnSync(process.execPath, [join(HERE, "..", "bridge", "stop.mjs")], { input: "garbage", encoding: "utf8" });
  assert.equal(s.status, 0); assert.equal(s.stdout, "");
});
await t("checkProcess: matching cwd + alive pid only", () => {
  const sd = join(root, "sessions"); mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, "1.json"), JSON.stringify({ pid: 1, cwd: relay.toUpperCase() }));
  writeFileSync(join(sd, "2.json"), JSON.stringify({ pid: 2, cwd: cmd }));
  assert.equal(checkProcess(relay, { sessionsDir: sd, alive: (p) => p === 1 }).ok, true);
  assert.equal(checkProcess(cmd, { sessionsDir: sd, alive: (p) => p === 1 }).ok, false);
  assert.equal(checkProcess(relay, { sessionsDir: join(root, "none") }).ok, false);
});
await t("checkLogin: logged out / expired fail, valid + unknown pass", () => {
  assert.equal(checkLogin({ authStatus: () => ({ loggedIn: false }) }).ok, false);
  assert.equal(checkLogin({ authStatus: () => ({ loggedIn: true, loginExpiresAt: "2020-01-01T00:00:00Z" }) }).ok, false);
  assert.equal(checkLogin({ authStatus: () => ({ loggedIn: true, loginExpiresAt: "2999-01-01T00:00:00Z" }) }).ok, true);
  assert.equal(checkLogin({ authStatus: () => null }).ok, true);
});
await t("checkBacklog: stuck only when waiting twice without draining; getWebhookInfo only", async () => {
  const calls = [];
  const d = { fetch: async (u) => { calls.push(u); return { status: 200, json: async () => ({ ok: true, result: { pending_update_count: 3 } }) }; } };
  const cfg = loadBridge(relay);
  assert.equal((await checkBacklog(cfg, null, d)).ok, true);
  assert.equal((await checkBacklog(cfg, 2, d)).ok, false);
  assert.equal((await checkBacklog(cfg, 5, d)).ok, true); // draining
  assert.ok(calls.every((u) => u.endsWith("/getWebhookInfo")));
  assert.equal((await checkBacklog(cfg, 3, { fetch: async () => { throw new Error("boom " + TOK_A); } })).ok, true);
});
const down = (extra = {}) => ({ sessionsDir: join(root, "none"), authStatus: () => ({ loggedIn: true }), toast: () => true, ...extra });
await t("watchdog: one alert per outage via the OTHER bot to its owner, then recovery", async () => {
  const stateFile = join(root, "wd.json"); const d = stub({ ...down(), stateFile });
  let r = await wdRun({ folder: relay }, d);
  assert.equal(r.action, "alert");
  const send = sends(d)[0];
  assert.ok(send.url.includes(TOK_B) && !send.url.includes(TOK_A), "alert goes through the other bridge's bot");
  assert.equal(JSON.parse(send.body).chat_id, "9");
  r = await wdRun({ folder: relay }, d);
  assert.equal(r.action, "dedupe");
  assert.equal(sends(d).length, 1);
  const sd = join(root, "live"); mkdirSync(sd, { recursive: true }); writeFileSync(join(sd, "1.json"), JSON.stringify({ pid: 1, cwd: relay }));
  r = await wdRun({ folder: relay }, { ...d, sessionsDir: sd, alive: () => true });
  assert.equal(r.action, "recovered");
  assert.equal(sends(d).length, 2);
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).alerted, null);
});
await t("watchdog: failed delivery is retried; --dry-run sends nothing, writes nothing", async () => {
  const stateFile = join(root, "wd2.json");
  const bad = stub({ ...down({ toast: () => false }), stateFile });
  bad.fetch = async () => { throw new Error("net"); };
  assert.equal((await wdRun({ folder: relay }, bad)).action, "alert");
  assert.equal((await wdRun({ folder: relay }, bad)).action, "alert"); // not marked alerted
  const dry = stub({ ...down(), stateFile: join(root, "wd3.json") });
  const r = await wdRun({ folder: relay, dryRun: true }, dry);
  assert.equal(r.action, "alert"); assert.ok(r.would);
  assert.equal(sends(dry).length, 0);
  assert.equal(existsSync(join(root, "wd3.json")), false);
});
await t("watchdog CLI --dry-run never prints a token", () => {
  const r = spawnSync(process.execPath, [join(HERE, "..", "bridge", "watchdog.mjs"), "--folder", relay, "--dry-run"], { encoding: "utf8", env: { ...process.env, LOCALAPPDATA: root } });
  const all = r.stdout + r.stderr;
  assert.ok(!all.includes("FAKE_TOKEN"), "no token in output");
  assert.match(all, /dry-run/); assert.match(all, /nothing sent/);
});
await t("register: task name and schtasks args", () => {
  assert.equal(taskName(relay), "MapleBridgeWatchdog-relay");
  const a = buildArgs(relay, 10);
  assert.deepEqual(a.slice(0, 7), ["/Create", "/TN", "MapleBridgeWatchdog-relay", "/SC", "MINUTE", "/MO", "10"]);
  assert.match(a[8], /watchdog\.mjs/); assert.match(a[8], /--folder/); assert.equal(a.at(-1), "/F");
});
rmSync(root, { recursive: true, force: true });
console.log(`bridge kit: ${n} tests passed`);
