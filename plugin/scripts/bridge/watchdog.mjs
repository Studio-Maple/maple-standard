#!/usr/bin/env node
// Watchdog for ONE Telegram bridge folder (docs/telegram-bridges.md). Run every 10 min by Task Scheduler (register-watchdog.mjs).
//   node watchdog.mjs --folder <bridge folder> [--dry-run]
// Checks: (1) a live claude session whose cwd is the folder (~/.claude/sessions/<pid>.json + pid alive),
//         (2) `claude auth status` says logged in and not expired, (3) the bot's backlog is not stuck
//         (getWebhookInfo pending_update_count; NEVER getUpdates, which would steal updates).
// On failure: ONE alert per outage through the OTHER bridge's bot to the owner's chat (id from that bridge's access.json
// allowlist) plus a Windows toast; ONE recovery note when it clears. Tokens are read inside this process only and never
// printed, logged or written; every outgoing/err string is scrubbed of them. --dry-run sends nothing and writes no state.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBridge, ownerChatId, readToken } from "./lib.mjs";

export const STUCK_MIN = 1; // pending updates that count as "waiting"
const norm = (p) => resolve(String(p)).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Check 1: a live session registered with this folder as cwd. */
export function checkProcess(folder, deps = {}) {
  const dir = deps.sessionsDir || join(homedir(), ".claude", "sessions");
  const alive = deps.alive || pidAlive;
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return { ok: false, detail: "no sessions registry" }; }
  for (const f of files) {
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (s?.cwd && s.pid && norm(s.cwd) === norm(folder) && alive(s.pid)) return { ok: true, detail: `pid ${s.pid}` };
    } catch { /* skip unreadable */ }
  }
  return { ok: false, detail: "no running claude session in the folder" };
}

/** Check 2: login valid. A failure to run the CLI is "unknown" (ok) so a flaky check never pages. */
export function checkLogin(deps = {}) {
  const status = deps.authStatus || (() => {
    const r = spawnSync("claude auth status", { encoding: "utf8", timeout: 30000, windowsHide: true, shell: true });
    if (r.error || !r.stdout) return null;
    try { return JSON.parse(r.stdout); } catch { return null; }
  });
  const s = status();
  if (!s) return { ok: true, detail: "login status unknown (skipped)" };
  if (s.loggedIn === false) return { ok: false, detail: "claude is logged out" };
  const exp = s.loginExpiresAt ? Date.parse(s.loginExpiresAt) : NaN;
  const now = (deps.now || Date.now)();
  if (!Number.isNaN(exp) && exp <= now) return { ok: false, detail: "claude login expired" };
  return { ok: true, detail: "logged in" };
}

/** Check 3: backlog not stuck. Needs the previous count; returns the new count for state. */
export async function checkBacklog(cfg, prev, deps = {}) {
  const token = (deps.readToken || readToken)(cfg.stateDir);
  if (!token) return { ok: true, detail: "no bot token (skipped)", pending: null };
  try {
    const res = await (deps.fetch || fetch)(`https://api.telegram.org/bot${token}/getWebhookInfo`, { signal: AbortSignal.timeout(15000) });
    const j = await res.json();
    if (!j?.ok) return { ok: true, detail: `getWebhookInfo not ok (http ${res.status})`, pending: null };
    const pending = Number(j.result?.pending_update_count) || 0;
    const stuck = pending >= STUCK_MIN && prev != null && prev >= STUCK_MIN && pending >= prev;
    return { ok: !stuck, detail: stuck ? `${pending} updates waiting, not draining (was ${prev})` : `${pending} pending`, pending };
  } catch {
    return { ok: true, detail: "telegram unreachable (skipped)", pending: null }; // never echo the error: it can carry the URL
  }
}

const scrub = (s, tokens) => tokens.filter(Boolean).reduce((a, t) => a.split(t).join("***"), String(s));

/** Send via the other bridge's bot. Returns { sent, detail }. */
export async function sendAlert(other, text, deps = {}) {
  const token = (deps.readToken || readToken)(other.stateDir);
  const chat = ownerChatId(other);
  if (!token || !chat) return { sent: false, detail: "alert bot token or owner chat id unavailable" };
  try {
    const res = await (deps.fetch || fetch)(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text }), signal: AbortSignal.timeout(15000),
    });
    return { sent: res.ok, detail: `http ${res.status}` };
  } catch {
    return { sent: false, detail: "send failed" };
  }
}

export function toast(title, body) {
  const ps = "$t=$env:WD_T;$b=$env:WD_B;[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];" +
    "$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent('ToastText02');$n=$x.GetElementsByTagName('text');" +
    "[void]$n.Item(0).AppendChild($x.CreateTextNode($t));[void]$n.Item(1).AppendChild($x.CreateTextNode($b));" +
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Bridge watchdog').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { env: { ...process.env, WD_T: title, WD_B: body }, windowsHide: true, timeout: 20000 });
  return r.status === 0;
}

function stateFile(folder) {
  const dir = join(process.env.LOCALAPPDATA || tmpdir(), "maple-bridge-watchdog");
  mkdirSync(dir, { recursive: true });
  return join(dir, `${basename(resolve(folder))}.json`);
}

/**
 * Core. opts: { folder, dryRun }. deps override every side effect (tests). Returns
 * { failures:[{check,detail}], checks, action: "none"|"alert"|"recovered"|"dedupe", would: text|null, sent }.
 */
export async function run(opts, deps = {}) {
  const folder = resolve(opts.folder);
  const cfg = loadBridge(folder);
  if (!cfg) throw new Error("no bridge.json in folder");
  const file = deps.stateFile || stateFile(folder);
  let state = {};
  try { state = JSON.parse(readFileSync(file, "utf8")); } catch { /* first run */ }

  const checks = { process: checkProcess(folder, deps), login: checkLogin(deps), backlog: await checkBacklog(cfg, state.pending ?? null, deps) };
  const failures = Object.entries(checks).filter(([, c]) => !c.ok).map(([check, c]) => ({ check, detail: c.detail }));
  const other = cfg.alertVia ? loadBridge(cfg.alertVia) : null;
  const res = { failures, checks, action: "none", would: null, sent: null };

  const down = failures.length > 0;
  let alertText = null;
  if (down && !state.alerted) { res.action = "alert"; alertText = `Bridge watchdog: the ${cfg.name} bridge looks DOWN.\n` + failures.map((f) => `- ${f.check}: ${f.detail}`).join("\n"); }
  else if (down) res.action = "dedupe";
  else if (state.alerted) { res.action = "recovered"; alertText = `Bridge watchdog: the ${cfg.name} bridge is back up.`; }
  res.would = alertText;

  if (!opts.dryRun) {
    let delivered = false;
    if (alertText) {
      const tokens = [other?.stateDir && readToken(other.stateDir), readToken(cfg.stateDir)];
      const text = scrub(alertText, tokens);
      const tg = other ? await sendAlert(other, text, deps) : { sent: false, detail: "no alertVia bridge" };
      const ts = (deps.toast || toast)(`${cfg.name} bridge ${down ? "DOWN" : "recovered"}`, text.slice(0, 200));
      res.sent = { telegram: tg.sent, toast: ts };
      delivered = tg.sent || ts;
    }
    const next = { pending: checks.backlog.pending ?? state.pending ?? null, alerted: state.alerted || null, at: new Date().toISOString() };
    if (res.action === "alert" && delivered) next.alerted = next.at;
    if (res.action === "recovered") next.alerted = null;
    try { writeFileSync(file, JSON.stringify(next)); } catch { /* best effort */ }
  }
  return res;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const folder = a.includes("--folder") ? a[a.indexOf("--folder") + 1] : null;
  if (!folder || !existsSync(folder)) { console.error("usage: watchdog.mjs --folder <bridge folder> [--dry-run]"); process.exit(64); }
  const dryRun = a.includes("--dry-run");
  try {
    const r = await run({ folder, dryRun });
    const name = loadBridge(folder)?.name;
    console.log(`${dryRun ? "[dry-run] " : ""}${name} bridge: ${r.failures.length ? "FAILING" : "healthy"} -> action ${r.action}`);
    for (const [k, c] of Object.entries(r.checks)) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${k}: ${c.detail}`);
    if (dryRun && r.would) console.log(`  would send (via the other bridge's bot + toast): ${r.would.replace(/\n/g, " | ")}`);
    if (dryRun) console.log("  nothing sent, no state written");
  } catch (e) {
    console.error(`watchdog error: ${String(e.message).slice(0, 200)}`);
    process.exit(1);
  }
}
