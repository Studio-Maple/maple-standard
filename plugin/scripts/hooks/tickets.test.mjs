#!/usr/bin/env node
// Session tickets contract (docs/session-tickets.md): the /ticket CLI and the SessionStart hook run as REAL processes through
// maple-secret against a fake desk (a local http server; the token is a fake value delivered via MAPLE_CRED_ env), the guard and
// the Stop / SessionEnd logic run in-process with an injected desk call. Never a real desk, never a real credential.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate } from "../../hooks/guard.mjs";
import { questionOptions, run as hookRun } from "../../hooks/tickets.mjs";
import { CLI_HARD_MS, CREATE_TIMEOUT_MS, main as cliMain } from "../tickets/cli.mjs";
import { request } from "../tickets/client.mjs";
import { cachePath, callDesk, mainRootFs } from "../tickets/lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "tickets", "cli.mjs");
const HOOK = join(HERE, "..", "..", "hooks", "tickets.mjs");
const TOKEN = "fake-desk-token-value";
const REF = "Fake-Desk-Token";
const tmp = mkdtempSync(join(tmpdir(), "tickets-"));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...a], { encoding: "utf8" });

// ---- fake desk -------------------------------------------------------------------------------------------------------
const desk = { tickets: new Map(), log: [], old: false, nextTask: 900, calls: [], waits: [], waitMode: "ok", apps: null, seen: [], appError: null };
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    desk.calls.push(`${req.method} ${req.url}`);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "unauthorized" });
    if (desk.old) return send(404, { error: "not_found" });
    const u = new URL(req.url, "http://x");
    const b = raw ? JSON.parse(raw) : {};
    const ref = (v) => { const m = /^#?T?(\d+)$/.exec(String(v)); return m ? `#T${Number(m[1])}` : null; };
    if (u.pathname === "/v1/tickets/health") return send(200, { ok: true, tickets: 1, app: "DemoApp", ...(desk.apps ? { apps: desk.apps } : {}) });
    desk.seen.push({ path: u.pathname, app: b.app ?? u.searchParams.get("app") ?? null });
    if (desk.appError) return send(400, { error: desk.appError, message: "desk says no", apps: ["alpha", "beta"] });
    if (u.pathname === "/v1/tickets" && req.method === "POST") {
      const r = ref(b.task_ref);
      if (!r) return send(400, { error: "bad_task_ref" });
      const cur = desk.tickets.get(b.session_id);
      if (cur?.task_ref === r) return send(200, { ticket: cur, previous: null, switched: false, unchanged: true });
      const ticket = { id: desk.log.length + 1, session_id: b.session_id, task_ref: r, opened_at: "2026-01-01T00:00:00Z" };
      desk.tickets.set(b.session_id, ticket);
      return send(201, { ticket, previous: cur ?? null, switched: Boolean(cur), unchanged: false });
    }
    if (u.pathname === "/v1/tickets/unbind") {
      const cur = desk.tickets.get(b.session_id) ?? null;
      desk.tickets.delete(b.session_id);
      desk.unbindReason = b.reason;
      return send(200, { session_id: b.session_id, ticket: cur, unbound: Boolean(cur) });
    }
    if (u.pathname === "/v1/tickets/current") return send(200, { session_id: u.searchParams.get("session_id"), ticket: desk.tickets.get(u.searchParams.get("session_id")) ?? null });
    if (u.pathname === "/v1/tickets/log" && req.method === "POST") {
      const cur = desk.tickets.get(b.session_id);
      if (!cur) return send(409, { error: "no_active_ticket", message: "no open ticket" });
      desk.log.push({ task_ref: cur.task_ref, text: b.text });
      return send(201, { entry: { task_ref: cur.task_ref, text: b.text } });
    }
    if (u.pathname === "/v1/tickets/wait" || u.pathname === "/v1/tickets/unwait") {
      desk.waits.push({ path: u.pathname, body: b });
      if (desk.waitMode === "404") return send(404, { error: "not_found" });
      if (desk.waitMode === "slow") return setTimeout(() => send(200, { ok: true }), 4000);
      return send(200, { ok: true });
    }
    if (u.pathname === "/v1/tickets/tasks") {
      const task_ref = `#T${desk.nextTask++}`;
      const ticket = { id: 99, session_id: b.session_id, task_ref, opened_at: "2026-01-01T00:00:00Z" };
      if (b.bind) desk.tickets.set(b.session_id, ticket);
      return send(201, { task_ref, title: b.title, ticket });
    }
    return send(404, { error: "not_found" });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const API = `http://127.0.0.1:${server.address().port}`;

// ---- fixtures ---------------------------------------------------------------------------------------------------------
let seq = 0;
/** A fresh git repo with a maple.config.json and a desks file pointing at `apiUrl`. */
function repo(maplework, { apiUrl = API, withDesk = true } = {}) {
  const root = join(tmp, `r${++seq}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q");
  writeFileSync(join(root, "maple.config.json"), JSON.stringify({ project: { name: "P", slug: "p" }, ...(maplework ? { maplework } : {}) }));
  writeFileSync(join(root, "a.txt"), "x");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "i");
  const desks = join(tmp, `desks${seq}.json`);
  writeFileSync(desks, JSON.stringify(withDesk ? [{ tenant: "Demo", kind: "local", stateDir: join(root, ".maplelens", "state"), apiUrl }] : []));
  process.env.MAPLE_DESKS_JSON = desks; // the in-process guard resolves the serving desk from process.env
  return { root, env: { ...process.env, MAPLE_DESKS_JSON: desks, MAPLE_CRED_FAKE_DESK_TOKEN: TOKEN } };
}
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const cacheOf = (root, sid) => readJson(cachePath(root, sid));
const eventsOf = (root) => { const p = join(root, ".maple", "ticket-events.jsonl"); return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []; };
function proc(file, args, { cwd, env, input = "" }) {
  return new Promise((res) => {
    const c = spawn(process.execPath, [file, ...args], { cwd, env, windowsHide: true });
    let stdout = ""; let stderr = "";
    c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (code) => res({ code, stdout, stderr }));
    c.stdin.end(input);
  });
}
const cli = (r, sid, ...args) => proc(CLI, [...args, "--session", sid], { cwd: r.root, env: r.env });
const edit = (r, sid, file = "src/a.ts", extra = {}) => evaluate({ session_id: sid, cwd: r.root, tool_name: "Edit", tool_input: { file_path: join(r.root, file), old_string: "a", new_string: "b" }, ...extra });
const sh = (r, sid, command, tool_name = "Bash") => evaluate({ session_id: sid, cwd: r.root, tool_name, tool_input: { command } });
const CFG = { tickets: "warn", writeTokenRef: REF };

try {
  await t("CLI: bind, unchanged, switch, log, show, done against the desk; the cache follows every call", async () => {
    const r = repo(CFG);
    const sid = "sess-cli-1";
    let x = await cli(r, sid, "T913");
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stdout, /bound to #T913/);
    assert.equal(cacheOf(r.root, sid).ticket.task_ref, "#T913");
    x = await cli(r, sid, "913");
    assert.match(x.stdout, /already on #T913/);
    x = await cli(r, sid, "#T7");
    assert.match(x.stdout, /switched to #T7 \(from #T913\)/);
    assert.equal(cacheOf(r.root, sid).ticket.task_ref, "#T7");
    x = await cli(r, sid, "log", "did the thing");
    assert.equal(x.code, 0, x.stderr);
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T7", text: "did the thing" });
    x = await cli(r, sid);
    assert.match(x.stdout, /ticket: #T7/);
    x = await cli(r, sid, "done");
    assert.match(x.stdout, /ticket closed: #T7/);
    assert.equal(cacheOf(r.root, sid).ticket, null);
    assert.ok(eventsOf(r.root).some((e) => e.kind === "switch"));
    assert.ok(!JSON.stringify(eventsOf(r.root)).includes(TOKEN) && !x.stdout.includes(TOKEN) && !x.stderr.includes(TOKEN));
  });

  await t("CLI: log with no ticket is the desk's 409 and clears the cache; new creates and binds; bad arg is a usage error", async () => {
    const r = repo(CFG);
    const sid = "sess-cli-2";
    let x = await cli(r, sid, "log", "orphan");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /no open ticket/);
    x = await cli(r, sid, "new", "Fix the thing");
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stdout, /created and bound #T9\d\d/);
    assert.match(cacheOf(r.root, sid).ticket.task_ref, /^#T9/);
    x = await cli(r, sid, "banana");
    assert.equal(x.code, 2);
  });

  await t("CLI: a desk that is not restarted (404) is 'too old', never 'unbound'; a dead desk is 'not reachable'; missing config / desk are named", async () => {
    const r = repo(CFG);
    desk.old = true;
    let x = await cli(r, "sess-cli-3", "T1");
    desk.old = false;
    assert.equal(x.code, 1);
    assert.match(x.stderr, /does not know tickets yet/);
    const dead = repo(CFG, { apiUrl: "http://127.0.0.1:1" });
    x = await cli(dead, "sess-cli-3", "T1");
    assert.match(x.stderr, /not reachable/);
    x = await cli(repo({ tickets: "warn" }), "sess-cli-3", "T1");
    assert.match(x.stderr, /no write credential/, "own desk without any token ref");
    x = await cli(repo(CFG, { withDesk: false }), "sess-cli-3", "T1");
    assert.match(x.stderr, /no desk serves this project/);
    const noCred = repo(CFG);
    delete noCred.env.MAPLE_CRED_FAKE_DESK_TOKEN;
    x = await cli(noCred, "sess-cli-3", "T1");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /not stored/);
  });

  await t("guard warn mode (default): edit without a ticket is allowed with a warning + event; a bound session is silent", async () => {
    const r = repo({ writeTokenRef: REF }); // tickets omitted = warn
    const res = await edit(r, "g1");
    assert.equal(res.deny, undefined);
    assert.match(res.warns.join("\n"), /\/ticket T### or \/ticket new "title"/);
    assert.equal(res.notices.length, 1);
    assert.deepEqual(eventsOf(r.root).map((e) => e.verdict), ["warned"]);
    await cli(r, "g1", "T5");
    const ok = await edit(r, "g1");
    assert.deepEqual(ok.warns, []);
    assert.equal(cacheOf(r.root, "g1").writesSinceLog, 1);
  });

  await t("guard block mode: denies edits and git commit without a ticket, allows after /ticket, counts writes, log resets the count", async () => {
    const r = repo({ tickets: "block", writeTokenRef: REF });
    for (const res of [await edit(r, "g2"), await sh(r, "g2", "git commit -m x"), await sh(r, "g2", "git status && git -C . commit -am y"), await sh(r, "g2", "git commit -m x", "PowerShell"), await sh(r, "g2", "git commit -m x", "mcp__win__PowerShell")]) {
      assert.match(res.deny ?? "", /Bind this session to a board task first: \/ticket T### or \/ticket new "title"/);
    }
    for (const tool of ["Write", "MultiEdit", "NotebookEdit"]) {
      const res = await evaluate({ session_id: "g2", cwd: r.root, tool_name: tool, tool_input: { file_path: join(r.root, "n.ipynb"), notebook_path: join(r.root, "n.ipynb") } });
      assert.ok(res.deny, tool);
    }
    await cli(r, "g2", "T5");
    assert.equal((await edit(r, "g2")).deny, undefined);
    assert.equal((await sh(r, "g2", "git commit -m x")).deny, undefined);
    assert.equal(cacheOf(r.root, "g2").writesSinceLog, 2);
    await cli(r, "g2", "log", "did it");
    assert.equal(cacheOf(r.root, "g2").writesSinceLog, 0);
  });

  await t("guard: not a commit, not gated (echo git commit, git status, plain reads); .maple/ writes and the /ticket CLI are always allowed", async () => {
    const r = repo({ tickets: "block", writeTokenRef: REF });
    for (const cmd of ["echo git commit", "git status", "git log --oneline", 'git commit-tree HEAD^{tree}', `node "${CLI}" T5 --session s`, "ls"]) {
      assert.equal((await sh(r, "g3", cmd)).deny, undefined, cmd);
    }
    assert.equal((await evaluate({ session_id: "g3", cwd: r.root, tool_name: "Read", tool_input: { file_path: join(r.root, "a.txt") } })).deny, undefined);
    assert.equal((await edit(r, "g3", ".maple/tickets/g3.json")).deny, undefined);
    assert.equal((await edit(r, "g3", ".maple/reminders.jsonl")).deny, undefined);
    assert.ok((await edit(r, "g3", "docs/.maple-not/x.md")).deny, "only the real .maple folder is exempt");
  });

  await t("guard: desk down or unconfigured never blocks (even in block mode); off is inert; no session id is inert; roles get no exemption", async () => {
    const down = repo({ tickets: "block", writeTokenRef: REF });
    mkdirSync(join(down.root, ".maple", "tickets"), { recursive: true });
    writeFileSync(cachePath(down.root, "g4"), JSON.stringify({ ticket: null, desk: { up: false, reason: "down" } }));
    const res = await edit(down, "g4");
    assert.equal(res.deny, undefined);
    assert.match(res.warns.join(""), /desk is unavailable/);
    assert.equal(eventsOf(down.root)[0].verdict, "desk-unavailable");
    assert.equal((await edit(repo({ tickets: "block" }), "g4")).warns.length, 0, "no writeTokenRef = unconfigured, never blocks");
    assert.equal((await edit(repo({ tickets: "off", writeTokenRef: REF }), "g4")).warns.length, 0);
    const blk = repo({ tickets: "block", writeTokenRef: REF });
    assert.equal((await edit(blk, "")).deny, undefined);
    mkdirSync(join(blk.root, ".maple"), { recursive: true });
    writeFileSync(join(blk.root, ".maple", "session-roles.json"), JSON.stringify([{ sessionId: "g5", role: "pm" }]));
    assert.ok((await edit(blk, "g5")).deny, "a pm session still needs a ticket");
  });

  await t("task create waits 30 s and a timeout never invites a blind retry (no duplicates, desk not marked down)", async () => {
    const tgt = { apiUrl: API, tokenRef: REF };
    assert.equal(callDesk(tgt, "POST", "/v1/tickets/tasks", {}, { spawn: () => ({ status: 6, stdout: "" }) }).kind, "down"); // default: unchanged for the hooks
    assert.equal(callDesk(tgt, "POST", "/v1/tickets/tasks", {}, { timeoutKind: true, spawn: () => ({ status: 6, stdout: "" }) }).kind, "timeout");
    const timedOut = await request({ url: API, method: "POST", path: "/v1/tickets/tasks", timeout: "250" }, "{}", { env: { MAPLELENS_WRITE_TOKEN: "t" }, fetchImpl: () => Promise.reject(Object.assign(new Error("x"), { name: "TimeoutError" })) });
    assert.equal(timedOut.code, 6);
    const refused = await request({ url: API, method: "POST", path: "/v1/tickets/tasks" }, "{}", { env: { MAPLELENS_WRITE_TOKEN: "t" }, fetchImpl: () => Promise.reject(new Error("ECONNREFUSED")) });
    assert.equal(refused.code, 4);
    const r = repo({ tickets: "block", writeTokenRef: REF });
    const prev = process.cwd();
    process.chdir(r.root);
    try {
      const seen = [];
      const x = cliMain(["new", "A new task", "--session", "ct1"], { env: r.env, call: (tg, m, p, b, o) => { seen.push({ p, o }); return { kind: "timeout", status: null, body: null }; } });
      assert.equal(x.code, 1);
      assert.match(x.stderr, /Do NOT run .ticket new again/);
      const create = seen.find((c) => c.p.startsWith("/v1/tickets/tasks"));
      assert.equal(create.o.timeoutMs, CREATE_TIMEOUT_MS);
      assert.equal(create.o.timeoutKind, true);
      assert.ok(CREATE_TIMEOUT_MS >= 30000 && CREATE_TIMEOUT_MS < CLI_HARD_MS);
      assert.ok(!existsSync(cachePath(r.root, "ct1")) || cacheOf(r.root, "ct1")?.desk?.up !== false); // a create that timed out does not mark the desk down
    } finally {
      process.chdir(prev);
    }
  });

  await t("slow is not down: a spawn-cap timeout is 'slow'; a slow session-start check keeps block mode armed; /ticket waits longer, says so, and repairs the cached desk", async () => {
    const tgt = { apiUrl: API, tokenRef: REF };
    assert.equal(callDesk(tgt, "GET", "/v1/tickets/health", undefined, { spawn: () => ({ error: Object.assign(new Error("t"), { code: "ETIMEDOUT" }) }) }).kind, "slow");
    assert.equal(callDesk(tgt, "GET", "/v1/tickets/health", undefined, { spawn: () => ({ error: Object.assign(new Error("e"), { code: "ENOENT" }) }) }).kind, "down");
    assert.equal(callDesk(tgt, "GET", "/v1/tickets/health", undefined, { spawn: () => ({ status: 4, stdout: "" }) }).kind, "down");
    // guard: block mode stays armed after a slow health check, and stays fail-open after a real "down"
    const r = repo({ tickets: "block", writeTokenRef: REF });
    mkdirSync(join(r.root, ".maple", "tickets"), { recursive: true });
    writeFileSync(cachePath(r.root, "sl1"), JSON.stringify({ ticket: null, desk: { up: false, reason: "slow" } }));
    assert.match((await edit(r, "sl1")).deny ?? "", /without a ticket/);
    // SessionStart: slow is cached as slow and the message tells the session to bind
    const st = hookRun({ hook_event_name: "SessionStart", session_id: "sl2", cwd: r.root }, { call: () => ({ kind: "slow", status: null, body: null }) });
    assert.equal(cacheOf(r.root, "sl2").desk.reason, "slow");
    assert.match(st.out.systemMessage, /timed out before an answer/);
    assert.match(st.out.systemMessage, /changes are blocked until then/);
    // CLI: every call carries the long cap; slow is reported as slow, never as "not reachable"
    const prev = process.cwd();
    process.chdir(r.root);
    try {
      const seen = [];
      const slow = (tg, m, p, b, o) => { seen.push(o); return { kind: "slow", status: null, body: null }; };
      let x = cliMain(["T5", "--session", "sl1"], { env: r.env, call: slow });
      assert.equal(x.code, 1);
      assert.match(x.stderr, /timed out after 45 s before the desk answered/);
      assert.doesNotMatch(x.stderr, /not reachable/);
      assert.ok(seen.length && seen.every((o) => o.hardMs === CLI_HARD_MS));
      assert.equal(cacheOf(r.root, "sl1").desk.reason, "slow", "a slow CLI call does not mark the desk down");
      // a working call repairs the stale desk record, then binds
      const ok = (tg, m, p) => p.includes("/health") ? { kind: "ok", status: 200, body: { app: "P", owner_queue: 1, owner_options: 1 } } : { kind: "ok", status: 200, body: { ticket: { task_ref: "#T5", opened_at: "2026-01-01T00:00:00Z" } } };
      x = cliMain(["T5", "--session", "sl1"], { env: r.env, call: ok });
      assert.equal(x.code, 0, x.stderr);
      const c = cacheOf(r.root, "sl1");
      assert.equal(c.desk.up, true);
      assert.equal(c.desk.ownerQueue, true);
      assert.equal(c.ticket.task_ref, "#T5");
      assert.equal((await edit(r, "sl1")).deny, undefined);
      // a desk that is really down is recorded as down, so block mode stops blocking a session that cannot bind
      writeFileSync(cachePath(r.root, "sl3"), JSON.stringify({ ticket: null, desk: { up: false, reason: "slow" } }));
      x = cliMain(["T5", "--session", "sl3"], { env: r.env, call: () => ({ kind: "down", status: null, body: null }) });
      assert.match(x.stderr, /not reachable/);
      assert.equal(cacheOf(r.root, "sl3").desk.reason, "down");
      assert.equal((await edit(r, "sl3")).deny, undefined);
    } finally {
      process.chdir(prev);
    }
  });

  await t("worktrees share the main checkout's cache (no git spawn needed to find it)", async () => {
    const r = repo({ tickets: "block", writeTokenRef: REF });
    const wt = join(r.root, ".worktrees", "slot");
    git(r.root, "worktree", "add", "-q", "-b", "agent/slot", wt);
    assert.equal(realpathSync.native(mainRootFs(wt)).toLowerCase(), realpathSync.native(r.root).toLowerCase());
    writeFileSync(join(wt, "maple.config.json"), readFileSync(join(r.root, "maple.config.json")));
    const x = await proc(CLI, ["T5", "--session", "wt1", "--cwd", wt], { cwd: wt, env: r.env });
    assert.equal(x.code, 0, x.stderr);
    assert.equal(existsSync(cachePath(r.root, "wt1")), true);
    assert.equal((await evaluate({ session_id: "wt1", cwd: wt, tool_name: "Edit", tool_input: { file_path: join(wt, "a.txt") } })).deny, undefined);
  });

  const call = (log, kind = "ok", body = { app: "DemoApp" }) => (target, method, path, payload) => { log.push({ method, path, payload }); return { kind, status: 200, body }; };
  const deskOf = () => ({ ok: true, apiUrl: API, tokenRef: REF, shared: false, appKey: null });

  await t("SessionStart: up = bind hint in additionalContext; down / old / no desk / unconfigured = loud systemMessage, cached as unavailable, never blocking; resume keeps the ticket", () => {
    const r = repo(CFG);
    const base = { cwd: r.root, session_id: "h1", hook_event_name: "SessionStart" };
    const log = [];
    let { out } = hookRun(base, { call: call(log), serving: deskOf });
    assert.match(out.hookSpecificOutput.additionalContext, /Bind a ticket before changing anything: \/ticket T### or \/ticket new "title"/);
    assert.equal(out.systemMessage, undefined);
    assert.deepEqual(log.map((l) => l.path), ["/v1/tickets/health"]);
    assert.equal(cacheOf(r.root, "h1").desk.up, true);
    for (const [kind, re, reason] of [["down", /not reachable/, "down"], ["old", /does not know tickets/, "old"], ["no-credential", /not stored/, "no-credential"]]) {
      ({ out } = hookRun({ ...base, session_id: "h-" + kind }, { call: call([], kind), serving: deskOf }));
      assert.match(out.systemMessage, re);
      assert.equal(cacheOf(r.root, "h-" + kind).desk.reason, reason);
    }
    ({ out } = hookRun({ ...base, session_id: "h-nd" }, { call: call([]), serving: () => ({ ok: false, reason: "no-desk" }) }));
    assert.equal(out, null, "no desk serves the project: silent");
    ({ out } = hookRun({ ...base, cwd: repo({ tickets: "warn" }).root }, { call: call([]) }));
    assert.equal(out, null, "no token ref anywhere: silent, no nag");
    assert.ok(eventsOf(r.root).some((e) => e.kind === "session-start" && e.desk === "down"));
    writeFileSync(cachePath(r.root, "h1"), JSON.stringify({ ticket: { task_ref: "#T5" }, writesSinceLog: 2 }));
    ({ out } = hookRun(base, { call: call([]), serving: deskOf }));
    assert.match(out.hookSpecificOutput.additionalContext, /already holds #T5/);
    assert.equal(cacheOf(r.root, "h1").ticket.task_ref, "#T5");
    assert.equal(hookRun({ ...base, cwd: repo({ tickets: "off", writeTokenRef: REF }).root }).out, null);
  });

  await t("Stop: block once when a bound session changed things since its last log; warn mode only a systemMessage; nothing when logged, unbound, or already continued", () => {
    const stop = (r, sid, extra = {}) => hookRun({ cwd: r.root, session_id: sid, hook_event_name: "Stop", ...extra }).out;
    const seed = (r, sid, c) => { mkdirSync(join(r.root, ".maple", "tickets"), { recursive: true }); writeFileSync(cachePath(r.root, sid), JSON.stringify(c)); };
    const b = repo({ tickets: "block", writeTokenRef: REF });
    seed(b, "s1", { ticket: { task_ref: "#T5" }, writesSinceLog: 3 });
    assert.deepEqual(stop(b, "s1"), { decision: "block", reason: 'Log what you did on your ticket: /ticket log "..."' });
    const again = stop(b, "s1", { stop_hook_active: true });
    assert.equal(again.decision, undefined, "never a second block in the same stop");
    assert.match(again.systemMessage, /Log what you did/);
    seed(b, "s2", { ticket: { task_ref: "#T5" }, writesSinceLog: 0 });
    assert.equal(stop(b, "s2"), null);
    seed(b, "s3", { ticket: null, writesSinceLog: 4 });
    assert.equal(stop(b, "s3"), null);
    const w = repo(CFG);
    seed(w, "s4", { ticket: { task_ref: "#T5" }, writesSinceLog: 1 });
    const o = stop(w, "s4");
    assert.equal(o.decision, undefined);
    assert.match(o.systemMessage, /Log what you did/);
  });

  await t("SessionEnd: unbinds with reason session-end and clears the cache; a failing desk never throws", () => {
    const r = repo(CFG);
    mkdirSync(join(r.root, ".maple", "tickets"), { recursive: true });
    writeFileSync(cachePath(r.root, "e1"), JSON.stringify({ ticket: { task_ref: "#T5" }, writesSinceLog: 1 }));
    const log = [];
    hookRun({ cwd: r.root, session_id: "e1", hook_event_name: "SessionEnd" }, { call: call(log), serving: deskOf });
    assert.deepEqual(log.map((l) => [l.path, l.payload.reason]), [["/v1/tickets/unbind", "session-end"]]);
    assert.equal(cacheOf(r.root, "e1").ticket, null);
    writeFileSync(cachePath(r.root, "e2"), JSON.stringify({ ticket: { task_ref: "#T5" } }));
    assert.equal(hookRun({ cwd: r.root, session_id: "e2", hook_event_name: "SessionEnd" }, { call: call([], "down"), serving: deskOf }).out, null);
    assert.equal(cacheOf(r.root, "e2").ticket.task_ref, "#T5");
  });

  await t("hook process chain: SessionStart through maple-secret health-checks the fake desk; Stop blocks once on stdout; unconfigured stays quiet outside git", async () => {
    const r = repo({ tickets: "block", writeTokenRef: REF });
    const ev = (name, extra = {}) => JSON.stringify({ cwd: r.root, session_id: "p1", hook_event_name: name, ...extra });
    let x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("SessionStart") });
    assert.equal(x.code, 0, x.stderr);
    assert.match(JSON.parse(x.stdout).hookSpecificOutput.additionalContext, /DemoApp.*is up/);
    assert.ok(desk.calls.includes("GET /v1/tickets/health"));
    await cli(r, "p1", "T5");
    await edit(r, "p1");
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("Stop") });
    assert.equal(JSON.parse(x.stdout).decision, "block");
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("SessionEnd") });
    assert.equal(x.code, 0);
    assert.equal(desk.unbindReason, "session-end");
    x = await proc(HOOK, [], { cwd: tmp, env: r.env, input: JSON.stringify({ cwd: tmp, session_id: "p2", hook_event_name: "SessionStart" }) });
    assert.equal(x.stdout, "");
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: "garbage" });
    assert.equal(x.code, 0);
  });

  // ---- D097: progress heartbeat ------------------------------------------------------------------------------------
  const at = (min) => new Date(Date.parse("2026-12-09T10:00:00Z") + min * 60000);
  const seedCache = (r, sid, c) => { mkdirSync(join(r.root, ".maple", "tickets"), { recursive: true }); writeFileSync(cachePath(r.root, sid), JSON.stringify(c)); };
  const beat = (r, sid, min, event = "PostToolUse", extra = {}) => hookRun({ cwd: r.root, session_id: sid, hook_event_name: event, ...extra }, { now: () => at(min), call: call([]), serving: deskOf }).out;

  await t("heartbeat: silent under 50 min, nudges at 50 with the minutes and the /ticket log text, on PostToolUse and UserPromptSubmit, never the network", () => {
    const r = repo(CFG);
    seedCache(r, "hb1", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString() });
    assert.equal(beat(r, "hb1", 49), null);
    const net = [];
    const out = hookRun({ cwd: r.root, session_id: "hb1", hook_event_name: "PostToolUse" }, { now: () => at(50), call: call(net), serving: deskOf }).out;
    assert.deepEqual(net, [], "no desk call on the hot path");
    assert.match(out.systemMessage, /Ticket #T5 has had no progress log for 50 min\. Log one now: \/ticket log "<what you did, what's next>"/);
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(out.hookSpecificOutput.additionalContext, /^Ticket #T5 has had no progress log for 50 min/);
    seedCache(r, "hb2", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString() });
    assert.equal(beat(r, "hb2", 61, "UserPromptSubmit").hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.ok(eventsOf(r.root).some((e) => e.kind === "heartbeat-nudge"));
  });

  await t("heartbeat: at most once per 10 min per session, then again; /ticket log resets the clock; no ticket or unknown clock stays quiet", async () => {
    const r = repo(CFG);
    seedCache(r, "hb3", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString() });
    assert.ok(beat(r, "hb3", 50));
    assert.equal(cacheOf(r.root, "hb3").lastNudgeAt, at(50).toISOString());
    assert.equal(beat(r, "hb3", 55), null);
    assert.equal(beat(r, "hb3", 59, "UserPromptSubmit"), null);
    assert.match(beat(r, "hb3", 60).systemMessage, /for 60 min/);
    await cli(r, "hb3", "T5");
    await cli(r, "hb3", "log", "did it");
    const c = cacheOf(r.root, "hb3");
    assert.ok(c.lastLogAt && c.lastNudgeAt === null, "log sets lastLogAt and clears the throttle");
    assert.equal(hookRun({ cwd: r.root, session_id: "hb3", hook_event_name: "PostToolUse" }, { now: () => new Date(), call: call([]), serving: deskOf }).out, null);
    seedCache(r, "hb4", { ticket: null, lastLogAt: at(0).toISOString() });
    assert.equal(beat(r, "hb4", 500), null);
    seedCache(r, "hb5", { ticket: { task_ref: "#T5" } });
    assert.equal(beat(r, "hb5", 500), null, "no clock yet: starts it, does not nag");
    assert.equal(cacheOf(r.root, "hb5").lastLogAt, at(500).toISOString());
    assert.ok(beat(r, "hb5", 551));
  });

  await t("heartbeat: bind and switch stamp lastLogAt; the opened_at of a ticket bound before the upgrade is the fallback; show prefers the desk's lastLogAt", async () => {
    const r = repo(CFG);
    await cli(r, "hb6", "T5");
    assert.ok(Date.now() - Date.parse(cacheOf(r.root, "hb6").lastLogAt) < 60000);
    seedCache(r, "hb7", { ticket: { task_ref: "#T5", opened_at: at(0).toISOString() } });
    assert.ok(beat(r, "hb7", 51), "old cache without lastLogAt falls back to opened_at");
    const noCall = (target, method, path) => ({ kind: "ok", status: 200, body: { ticket: { task_ref: "#T5", opened_at: "2026-01-01T00:00:00Z", lastLogAt: "2026-12-09T09:00:00Z" } } });
    const { main } = await import("../tickets/cli.mjs");
    const res = main(["show", "--session", "hb8", "--cwd", r.root], { env: r.env, call: noCall, now: at(0) });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(cacheOf(r.root, "hb8").lastLogAt, "2026-12-09T09:00:00Z");
  });

  await t("heartbeat: maplework.heartbeatMinutes is the threshold; tickets off = no heartbeat", () => {
    const r = repo({ ...CFG, heartbeatMinutes: 20 });
    seedCache(r, "hb9", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString() });
    assert.equal(beat(r, "hb9", 19), null);
    assert.match(beat(r, "hb9", 20).systemMessage, /for 20 min/);
    const off = repo({ tickets: "off", writeTokenRef: REF });
    seedCache(off, "hb10", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString() });
    assert.equal(beat(off, "hb10", 500), null);
  });

  // ---- D097: owner-question mirror ---------------------------------------------------------------------------------
  const ask = (answer) => ({ questions: [{ question: "Which database should we use?", header: "DB", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }], multiSelect: false }], ...(answer ? { answers: answer } : {}) });
  const pre = (r, sid, input, deps) => hookRun({ cwd: r.root, session_id: sid, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: input }, deps);
  const post = (r, sid, deps, resp = {}) => hookRun({ cwd: r.root, session_id: sid, hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_input: ask(), tool_response: resp }, deps);

  await t("question mirror: PreToolUse posts {session, text} (first question, <=192 chars, kind question) to /v1/tickets/wait with a tight timeout; PostToolUse posts {session} to /unwait; answers are never sent", () => {
    const r = repo(CFG);
    seedCache(r, "q1", { ticket: { task_ref: "#T5" }, lastLogAt: new Date().toISOString() });
    const log = [];
    const opts = [];
    const spy = (target, method, path, payload, o) => { opts.push(o); return call(log)(target, method, path, payload); };
    const long = { questions: [{ question: "x".repeat(500) }, { question: "second question" }] };
    assert.equal(pre(r, "q1", long, { call: spy, serving: deskOf }).out, null);
    assert.deepEqual(log[0], { method: "POST", path: "/v1/tickets/wait", payload: { session_id: "q1", text: "x".repeat(192), kind: "question" } });
    assert.ok(opts[0].hardMs <= 1500 && opts[0].timeoutMs <= 1500, "the question is never held more than ~1.5 s");
    post(r, "q1", { call: spy, serving: deskOf }, { answers: { "Which database": "SECRET-ANSWER-TEXT" } });
    assert.deepEqual(log[1], { method: "POST", path: "/v1/tickets/unwait", payload: { session_id: "q1" } });
    assert.ok(!JSON.stringify(log).includes("SECRET-ANSWER-TEXT") && !JSON.stringify(eventsOf(r.root)).includes("SECRET-ANSWER-TEXT"));
    assert.equal(cacheOf(r.root, "q1").ownerWait, null);
    assert.deepEqual(eventsOf(r.root).filter((e) => e.kind.startsWith("owner-")).map((e) => [e.kind, e.verdict]), [["owner-wait", "waiting"], ["owner-unwait", "cleared"]]);
  });

  await t("question mirror: a desk whose health lacks owner_queue is not called (event verdict old); SessionStart caches the capability", () => {
    const r = repo(CFG);
    const log = [];
    hookRun({ cwd: r.root, session_id: "q6", hook_event_name: "SessionStart" }, { call: call(log, "ok", { app: "D", owner_queue: 1, last_log_at: 1 }), serving: deskOf });
    assert.equal(cacheOf(r.root, "q6").desk.ownerQueue, true);
    hookRun({ cwd: r.root, session_id: "q7", hook_event_name: "SessionStart" }, { call: call(log, "ok", { app: "D" }), serving: deskOf });
    assert.equal(cacheOf(r.root, "q7").desk.ownerQueue, false);
    const c = cacheOf(r.root, "q7");
    seedCache(r, "q7", { ...c, ticket: { task_ref: "#T5" } });
    log.length = 0;
    pre(r, "q7", ask(), { call: call(log), serving: deskOf });
    assert.deepEqual(log, []);
    assert.equal(eventsOf(r.root).at(-1).verdict, "old");
  });

  await t("question mirror options: mapping, (Recommended) suffix, truncation, dedupe, limits; only sent when health advertised owner_options", () => {
    const opts = (...o) => ({ questions: [{ question: "Pick one?", options: o }] });
    assert.deepEqual(questionOptions(opts({ label: "Postgres (Recommended)", description: "relational" }, { label: "SQLite" })), [{ label: "Postgres", description: "relational", recommended: true }, { label: "SQLite" }]);
    assert.equal(questionOptions(opts({ label: "A", description: "d".repeat(500) }, { label: "B" }))[0].description.length, 300);
    assert.deepEqual(questionOptions(opts({ label: "Same" }, { label: "same (Recommended)" }, { label: "Other" })).map((o) => o.label), ["Same", "Other"], "case-insensitive dedupe keeps the first");
    assert.deepEqual(questionOptions(opts({ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }, { label: "E" })).map((o) => o.label), ["A", "B", "C", "D"], "at most 4");
    assert.equal(questionOptions(opts({ label: "Only (Recommended)" })), undefined, "fewer than 2 entries -> no options");
    assert.equal(questionOptions(opts({ label: "x".repeat(61) }, { label: "ok" })), undefined, "an over-long label is dropped, leaving fewer than 2");
    assert.equal(questionOptions({ question: "no options" }), undefined);
    const r = repo(CFG);
    const log = [];
    hookRun({ cwd: r.root, session_id: "o1", hook_event_name: "SessionStart" }, { call: call(log, "ok", { app: "D", owner_queue: 1, owner_options: 1 }), serving: deskOf });
    assert.equal(cacheOf(r.root, "o1").desk.ownerOptions, true);
    seedCache(r, "o1", { ...cacheOf(r.root, "o1"), ticket: { task_ref: "#T5" } });
    log.length = 0;
    pre(r, "o1", { questions: [{ question: "DB?", options: [{ label: "A (Recommended)", description: "a" }, { label: "B" }] }] }, { call: call(log), serving: deskOf });
    assert.deepEqual(log[0].payload.options, [{ label: "A", description: "a", recommended: true }, { label: "B" }]);
    // a desk without owner_options never gets them
    hookRun({ cwd: r.root, session_id: "o2", hook_event_name: "SessionStart" }, { call: call(log, "ok", { app: "D", owner_queue: 1 }), serving: deskOf });
    assert.equal(cacheOf(r.root, "o2").desk.ownerOptions, false);
    seedCache(r, "o2", { ...cacheOf(r.root, "o2"), ticket: { task_ref: "#T5" } });
    log.length = 0;
    pre(r, "o2", ask(), { call: call(log), serving: deskOf });
    assert.equal("options" in log[0].payload, false);
  });

  await t("question mirror options: a 400 retries once without options (same hard cap); a 400 without options is not retried", () => {
    const r = repo(CFG);
    hookRun({ cwd: r.root, session_id: "o3", hook_event_name: "SessionStart" }, { call: call([], "ok", { app: "D", owner_queue: 1, owner_options: 1 }), serving: deskOf });
    seedCache(r, "o3", { ...cacheOf(r.root, "o3"), ticket: { task_ref: "#T5" } });
    const seen = [];
    const flaky = (target, method, path, payload, o) => { seen.push({ payload, o }); return payload.options ? { kind: "http", status: 400, body: { error: "secret_in_detail" } } : { kind: "ok", status: 200, body: {} }; };
    pre(r, "o3", ask(), { call: flaky, serving: deskOf });
    assert.equal(seen.length, 2);
    assert.ok(seen[0].payload.options && !("options" in seen[1].payload));
    assert.ok(seen[1].o.hardMs <= 1500 && seen[1].o.timeoutMs <= 1000);
    assert.equal(eventsOf(r.root).filter((e) => e.kind === "owner-wait").at(-1).verdict, "waiting");
    seen.length = 0;
    const always400 = (target, method, path, payload, o) => { seen.push(payload); return { kind: "http", status: 400, body: {} }; };
    pre(r, "o3", ask(), { call: always400, serving: deskOf });
    assert.equal(seen.length, 2, "the retry happens once, then fail open");
    assert.equal(eventsOf(r.root).filter((e) => e.kind === "owner-wait").at(-1).verdict, "http");
    seen.length = 0;
    pre(r, "o3", { questions: [{ question: "one option", options: [{ label: "A" }] }] }, { call: always400, serving: deskOf });
    assert.equal(seen.length, 1, "no options sent -> a 400 is not retried");
  });

  await t("question mirror: no ticket, other tools, off or unconfigured = no desk call at all", () => {
    const r = repo(CFG);
    const log = [];
    pre(r, "q2", ask(), { call: call(log), serving: deskOf });
    hookRun({ cwd: r.root, session_id: "q2", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }, { call: call(log), serving: deskOf });
    seedCache(r, "q2", { ticket: { task_ref: "#T5" } });
    hookRun({ cwd: r.root, session_id: "q2", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }, { call: call(log), serving: deskOf });
    post(r, "q2", { call: call(log), serving: deskOf });
    pre(repo({ tickets: "warn" }), "q3", ask(), { call: call(log), serving: deskOf });
    assert.deepEqual(log, [], "no ticket, wrong tool, and a post without a pending wait never call the desk");
  });

  await t("question mirror fails open: 404 (desk not updated), network error and credential errors never throw or block; one event each; no unwait after a wait that never landed", () => {
    for (const [kind, unwaitCalled] of [["old", false], ["down", true], ["no-credential", false], ["http", false]]) {
      const r = repo(CFG);
      seedCache(r, "q4", { ticket: { task_ref: "#T5" } });
      const log = [];
      assert.equal(pre(r, "q4", ask(), { call: call(log, kind), serving: deskOf }).out, null);
      assert.equal(post(r, "q4", { call: call(log, kind), serving: deskOf }).out, null);
      assert.deepEqual(log.map((l) => l.path), unwaitCalled ? ["/v1/tickets/wait", "/v1/tickets/unwait"] : ["/v1/tickets/wait"], kind);
      assert.equal(eventsOf(r.root).filter((e) => e.kind === "owner-wait").length, 1);
      assert.equal(eventsOf(r.root).find((e) => e.kind === "owner-wait").verdict, kind);
      assert.equal(cacheOf(r.root, "q4").ownerWait, null);
    }
    const r = repo(CFG);
    seedCache(r, "q5", { ticket: { task_ref: "#T5" } });
    assert.equal(pre(r, "q5", ask(), { call: call([]), serving: () => ({ ok: false, reason: "no-desk" }) }).out, null);
    assert.equal(eventsOf(r.root)[0].verdict, "no-desk");
  });

  // Real processes pay for node start-up and the maple-secret wrapper inside the production 1.5 s cap (MIRROR_HARD_MS), so on a busy
  // machine a call honestly ends "slow" (never reaching the desk). The payload/order proof is the in-process test above; here each
  // hop passes when it was DELIVERED (the desk saw the exact payload) or HONESTLY RECORDED as slow/down in the events, never silently lost.
  await t("question mirror, real processes against the fake desk: wait and unwait are delivered with the right payload or honestly recorded as slow; 404 is old (or slow) and a hung desk fails open (down or slow), exit 0, no stdout", async () => {
    const r = repo(CFG);
    seedCache(r, "qp1", { ticket: { task_ref: "#T5" }, lastLogAt: new Date().toISOString() });
    const ev = (name) => JSON.stringify({ cwd: r.root, session_id: "qp1", hook_event_name: name, tool_name: "AskUserQuestion", tool_input: ask(), tool_response: { answers: { q: "PRIVATE" } } });
    const verdicts = (kind) => eventsOf(r.root).filter((e) => e.kind === kind).map((e) => e.verdict);
    desk.waits.length = 0;
    let x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("PreToolUse") });
    assert.equal(x.code, 0, x.stderr);
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("PostToolUse") });
    assert.equal(x.code, 0, x.stderr);
    const waitV = verdicts("owner-wait").at(-1), unwaitV = verdicts("owner-unwait").at(-1);
    assert.ok(["waiting", "slow"].includes(waitV), `wait verdict ${waitV}`);
    assert.ok(["cleared", "slow"].includes(unwaitV), `unwait verdict ${unwaitV}`);
    // a delivered verdict means the desk saw it; a slow one may or may not have (the desk can get it after the cap), so only assert what is certain
    const waitMsg = { path: "/v1/tickets/wait", body: { session_id: "qp1", text: "Which database should we use?", kind: "question" } };
    const unwaitMsg = { path: "/v1/tickets/unwait", body: { session_id: "qp1" } };
    if (waitV === "waiting") assert.deepEqual(desk.waits.filter((w) => w.path === "/v1/tickets/wait"), [waitMsg]);
    if (unwaitV === "cleared") assert.deepEqual(desk.waits.filter((w) => w.path === "/v1/tickets/unwait"), [unwaitMsg]);
    if (waitV === "waiting" && unwaitV === "cleared") assert.deepEqual(desk.waits, [waitMsg, unwaitMsg]);
    for (const w of desk.waits) assert.ok(w.path === waitMsg.path || w.path === unwaitMsg.path);
    assert.ok(!JSON.stringify(desk.waits).includes("PRIVATE"));
    desk.waitMode = "404";
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("PreToolUse") });
    assert.equal(x.code, 0); assert.equal(x.stdout, "");
    assert.ok(["old", "slow"].includes(verdicts("owner-wait").at(-1)), `404 verdict ${verdicts("owner-wait").at(-1)}`);
    desk.waitMode = "slow";
    x = await proc(HOOK, [], { cwd: r.root, env: r.env, input: ev("PreToolUse") });
    desk.waitMode = "ok";
    // the hung desk never blocks the question: it exits 0 with nothing on stdout; the 1.5 s cap itself is asserted on the call options in-process
    assert.equal(x.code, 0); assert.equal(x.stdout, "");
    assert.ok(["down", "slow"].includes(verdicts("owner-wait").at(-1)), `hung-desk verdict ${verdicts("owner-wait").at(-1)}`);
  });
  // ---- shared desk: a project with no desk of its own is served by the desk whose floor.sources[] lists it --------------
  /** A hub desk (own root, desk.json with floor.sources) + a consumer project with NO desk of its own and NO writeTokenRef. */
  function shared({ hubApi = API, hubSources, own = false, ownApp = "ownapp" } = {}) {
    const hub = join(tmp, `hub${++seq}`);
    const intentRepo = join(tmp, `intent${seq}`);
    mkdirSync(join(hub, ".maplelens", "state"), { recursive: true });
    mkdirSync(join(intentRepo, "smart-app"), { recursive: true });
    const sources = hubSources ?? [{ app: "Hub", intentRepo, intentFolder: "hub" }, { app: "Smart App", intentRepo, intentFolder: "smart-app" }];
    writeFileSync(join(hub, ".maplelens", "desk.json"), JSON.stringify({ app: "Hub", localWriteCredential: REF, floor: { sources } }));
    const root = join(tmp, `c${seq}`);
    mkdirSync(root, { recursive: true });
    git(root, "init", "-q");
    writeFileSync(join(root, "maple.config.json"), JSON.stringify({ project: { name: "P", slug: "p" }, docs: { intentRepo, intentFolder: "smart-app" } }));
    writeFileSync(join(root, "a.txt"), "x");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "i");
    const registry = [{ tenant: "hub", app: "Hub", kind: "local", stateDir: join(hub, ".maplelens", "state"), apiUrl: hubApi }];
    if (own) {
      mkdirSync(join(root, ".maplelens", "state"), { recursive: true });
      writeFileSync(join(root, ".maplelens", "desk.json"), JSON.stringify({ app: ownApp, localWriteCredential: REF }));
      registry.unshift({ tenant: "own", app: ownApp, kind: "local", stateDir: join(root, ".maplelens", "state"), apiUrl: API });
    }
    const desks = join(tmp, `desks${seq}.json`);
    writeFileSync(desks, JSON.stringify(registry));
    process.env.MAPLE_DESKS_JSON = desks;
    return { root, env: { ...process.env, MAPLE_DESKS_JSON: desks, MAPLE_CRED_FAKE_DESK_TOKEN: TOKEN } };
  }
  const reset = () => { desk.apps = null; desk.seen.length = 0; desk.appError = null; desk.tickets.clear(); };
  const sessionStart = (r, sid) => proc(HOOK, [], { cwd: r.root, env: r.env, input: JSON.stringify({ cwd: r.root, session_id: sid, hook_event_name: "SessionStart" }) });

  await t("shared desk: a desk-less project is routed by intentFolder to the desk listing it, token ref from that desk, `app` on every call", async () => {
    reset(); desk.apps = ["hub", "smartapp"];
    const r = shared();
    assert.equal("maplework" in readJson(join(r.root, "maple.config.json")), false, "the project never sets writeTokenRef");
    let x = await cli(r, "sh1", "T913");
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stdout, /bound to #T913/);
    x = await cli(r, "sh1", "log", "did it");
    x = await cli(r, "sh1");
    x = await cli(r, "sh1", "new", "Another");
    x = await cli(r, "sh1", "done");
    assert.equal(x.code, 0, x.stderr);
    assert.ok(desk.seen.length >= 5);
    assert.ok(desk.seen.every((c) => c.app === "smartapp"), JSON.stringify(desk.seen));
    assert.deepEqual(new Set(desk.seen.map((c) => c.path)), new Set(["/v1/tickets", "/v1/tickets/log", "/v1/tickets/current", "/v1/tickets/tasks", "/v1/tickets/unbind"]));
    assert.ok(!x.stdout.includes(TOKEN) && !x.stderr.includes(TOKEN));
    // SessionStart (real process) health-checks and caches the app it will send
    const h = await sessionStart(r, "sh2");
    assert.equal(h.code, 0, h.stderr);
    assert.match(JSON.parse(h.stdout).hookSpecificOutput.additionalContext, /is up/);
    assert.equal(cacheOf(r.root, "sh2").desk.sendApp, "smartapp");
    // matched by the source's projectDir alone (no intent config in the project)
    const r2 = shared();
    const dj = readJson(join(dirname(JSON.parse(readFileSync(process.env.MAPLE_DESKS_JSON, "utf8"))[0].stateDir), "desk.json"));
    dj.floor.sources[1] = { app: "Smart App", projectDir: r2.root };
    writeFileSync(join(dirname(JSON.parse(readFileSync(process.env.MAPLE_DESKS_JSON, "utf8"))[0].stateDir), "desk.json"), JSON.stringify(dj));
    writeFileSync(join(r2.root, "maple.config.json"), JSON.stringify({ project: { name: "P", slug: "p" } }));
    desk.seen.length = 0;
    x = await cli(r2, "sh3", "T5");
    assert.equal(x.code, 0, x.stderr);
    assert.equal(desk.seen.at(-1).app, "smartapp");
  });

  await t("shared desk: health without `apps` (older desk) = hooks silent, CLI says the desk does not support other apps; unlisted app likewise", async () => {
    reset();
    const r = shared();
    let x = await cli(r, "sh4", "T1");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /does not support other apps yet/);
    assert.deepEqual(desk.seen, [], "no ticket call is made without a listed app");
    x = await sessionStart(r, "sh4");
    assert.equal(x.code, 0); assert.equal(x.stdout, "", "SessionStart is silent");
    assert.equal(cacheOf(r.root, "sh4").desk.silent, true);
    assert.equal((await edit(r, "sh4")).warns.length, 0, "the guard is silent too");
    assert.equal(hookRun({ cwd: r.root, session_id: "sh4", hook_event_name: "Stop" }).out, null);
    desk.apps = ["other"];
    x = await cli(r, "sh5", "T1");
    assert.match(x.stderr, /does not list this project.*it knows: other/);
    x = await sessionStart(r, "sh5");
    assert.equal(x.stdout, "");
    desk.apps = null;
  });

  await t("shared desk: 400 unknown_app / wrong_app print the desk's message and known keys; use_own_desk is named; hooks stay silent", async () => {
    reset(); desk.apps = ["smartapp"];
    const r = shared();
    desk.appError = "unknown_app";
    let x = await cli(r, "sh6", "T1");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /unknown_app: desk says no \(known apps: alpha, beta\)/);
    desk.appError = "wrong_app";
    x = await cli(r, "sh6", "T1");
    assert.match(x.stderr, /wrong_app: desk says no/);
    desk.appError = "use_own_desk";
    x = await cli(r, "sh6", "T1");
    assert.match(x.stderr, /use_own_desk/);
    // hooks: a 400 on the owner-question mirror fails open and silently
    seedCache(r, "sh6", { ticket: { task_ref: "#T5" }, desk: { up: true, sendApp: "smartapp" } });
    const bad = () => ({ kind: "http", status: 400, body: { error: "unknown_app" } });
    assert.equal(pre(r, "sh6", ask(), { call: bad }).out, null);
    desk.appError = null;
  });

  await t("shared desk: `app` rides on the owner-question mirror and SessionEnd; no listed app = none sent", () => {
    const r = repo(CFG);
    const sv = () => ({ ok: true, apiUrl: API, tokenRef: REF, shared: true, appKey: "smartapp" });
    hookRun({ cwd: r.root, session_id: "sh7", hook_event_name: "SessionStart" }, { call: call([], "ok", { app: "Hub", apps: ["smartapp"], owner_queue: 1 }), serving: sv });
    seedCache(r, "sh7", { ...cacheOf(r.root, "sh7"), ticket: { task_ref: "#T5" } });
    const log = [];
    pre(r, "sh7", ask(), { call: call(log), serving: sv });
    post(r, "sh7", { call: call(log), serving: sv });
    hookRun({ cwd: r.root, session_id: "sh7", hook_event_name: "SessionEnd" }, { call: call(log), serving: sv });
    assert.deepEqual(log.map((l) => [l.path, l.payload.app]), [["/v1/tickets/wait", "smartapp"], ["/v1/tickets/unwait", "smartapp"], ["/v1/tickets/unbind", "smartapp"]]);
    // a project-local desk whose health has no `apps` sends no app at all (the desk's own source)
    const own = () => ({ ok: true, apiUrl: API, tokenRef: REF, shared: false, appKey: "ownapp" });
    hookRun({ cwd: r.root, session_id: "sh8", hook_event_name: "SessionStart" }, { call: call([], "ok", { app: "D", owner_queue: 1 }), serving: own });
    seedCache(r, "sh8", { ...cacheOf(r.root, "sh8"), ticket: { task_ref: "#T5" } });
    const log2 = [];
    pre(r, "sh8", ask(), { call: call(log2), serving: own });
    assert.equal("app" in log2[0].payload, false);
  });

  await t("no serving desk: the CLI prints one clear line naming the intent folder; SessionStart, the guard and the other hooks are silent", async () => {
    reset();
    const r = shared({ hubSources: [{ app: "Someone Else", intentRepo: join(tmp, "nowhere"), intentFolder: "else" }] });
    const x = await cli(r, "sh9", "T1");
    assert.equal(x.code, 1);
    assert.equal(x.stderr.trim(), "ticket: no desk serves this project (intent folder smart-app)");
    assert.deepEqual(desk.seen, []);
    const h = await sessionStart(r, "sh9");
    assert.equal(h.code, 0); assert.equal(h.stdout, ""); assert.equal(h.stderr, "");
    const ctl = repo({ tickets: "block" }, { withDesk: false });
    assert.equal((await edit(ctl, "sh9")).deny, undefined, "block mode never blocks when nothing serves the project");
    assert.equal((await edit(ctl, "sh9")).warns.length, 0);
  });

  await t("shared desk: a floor source that has its own api is not served by the shared desk", async () => {
    reset(); desk.apps = ["smartapp"];
    const intentRepo = join(tmp, "intent-api");
    const r = shared({ hubSources: [{ app: "Smart App", api: "http://127.0.0.1:9", intentRepo, intentFolder: "smart-app" }] });
    const x = await cli(r, "sh12", "T1");
    assert.match(x.stderr, /no desk serves this project/);
  });

  await t("a project-local desk still wins over a shared desk that also lists the project; its app is sent when its health lists it", async () => {
    reset(); desk.apps = ["ownapp"];
    const r = shared({ hubApi: "http://127.0.0.1:1", own: true }); // the hub is dead: success proves the own desk was used
    const x = await cli(r, "sh10", "T7");
    assert.equal(x.code, 0, x.stderr);
    assert.equal(desk.seen.at(-1).app, "ownapp");
    reset(); // no `apps` in health: no app is sent (the desk's own source)
    const y = await cli(r, "sh11", "T7");
    assert.equal(y.code, 0, y.stderr);
    assert.equal(desk.seen.at(-1).app, null);
  });

  await t("guard: an unparseable PreToolUse payload fails open but leaves a payload-error event and a stderr line (#T27)", async () => {
    const r = repo({ writeTokenRef: REF });
    const GUARD = join(HERE, "..", "..", "hooks", "guard.mjs");
    const run = (input, cwd) => spawnSync(process.execPath, [GUARD], { input, cwd, encoding: "utf8", env: { ...r.env, CLAUDE_PROJECT_DIR: cwd } });
    const x = run("{ not json", r.root);
    assert.equal(x.status, 0, "still fails open");
    assert.equal(x.stdout, "");
    assert.match(x.stderr, /payload did not parse/);
    const ev = eventsOf(r.root);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].kind, "pretool");
    assert.equal(ev[0].verdict, "payload-error");
    // a valid payload leaves no such event; a project with tickets off still fails open and only prints the stderr line
    assert.equal(run(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "a.txt" }, cwd: r.root }), r.root).status, 0);
    assert.equal(eventsOf(r.root).length, 1);
    const off = repo({ tickets: "off" });
    const y = run("", off.root);
    assert.equal(y.status, 0);
    assert.match(y.stderr, /payload did not parse/);
    assert.deepEqual(eventsOf(off.root), []);
  });
  // ---- /ticket wait --------------------------------------------------------------------------------------------------
  await t("wait: posts a WAITING: log entry through the log path and caches the wait; show prints it; empty or blank reason is exit 2 and posts nothing", async () => {
    const r = repo(CFG);
    const sid = "wt1";
    await cli(r, sid, "T5");
    const before = desk.log.length;
    let x = await cli(r, sid, "wait");
    assert.equal(x.code, 2);
    assert.match(x.stderr, /wait needs what you wait on/);
    x = cliMain(["wait", "   ", "--session", sid, "--cwd", r.root], { env: r.env });
    assert.equal(x.code, 2);
    assert.equal(desk.log.length, before, "nothing posted for a refused wait");
    x = await cli(r, sid, "wait", "the", "owner", "to", "pick", "an", "option");
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stdout, /^waiting on #T5: the owner to pick an option/);
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T5", text: "WAITING: the owner to pick an option" });
    const c = cacheOf(r.root, sid);
    assert.equal(c.waiting.on, "the owner to pick an option");
    assert.ok(Date.parse(c.waiting.since) > 0);
    assert.equal(c.writesSinceLog, 0);
    assert.ok(Date.now() - Date.parse(c.lastLogAt) < 60000);
    assert.ok(eventsOf(r.root).some((e) => e.kind === "wait" && e.task_ref === "#T5"));
    x = await cli(r, sid);
    assert.match(x.stdout, /waiting on: the owner to pick an option \(since /);
    x = await cli(r, sid, "wait", "x".repeat(995));
    assert.equal(x.code, 2, "prefix counts toward the 1000 character limit");
  });

  await t("wait: /ticket log with a text starting WAITING: (case-sensitive, after trimming) is exactly /ticket wait; an empty reason is exit 2; lowercase is a plain log", async () => {
    const r = repo(CFG);
    const sid = "wt10";
    await cli(r, sid, "T5");
    const before = desk.log.length;
    let x = await cli(r, sid, "log", "WAITING:");
    assert.equal(x.code, 2);
    assert.match(x.stderr, /wait needs what you wait on/);
    x = await cli(r, sid, "log", "  WAITING:    ");
    assert.equal(x.code, 2);
    assert.equal(desk.log.length, before, "nothing posted for an empty reason");
    assert.equal(cacheOf(r.root, sid).waiting ?? null, null);
    x = await cli(r, sid, "log", "  WAITING: the owner to answer  ");
    assert.equal(x.code, 0, x.stderr);
    assert.equal(x.stdout.trim(), "waiting on #T5: the owner to answer");
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T5", text: "WAITING: the owner to answer" });
    assert.equal(cacheOf(r.root, sid).waiting.on, "the owner to answer");
    const kinds = eventsOf(r.root).map((e) => e.kind);
    assert.ok(kinds.includes("wait") && !kinds.includes("log"), "event kind is wait, not log");
    x = await cli(r, sid, "wait", "the owner to answer");
    assert.equal(x.stdout.trim(), "waiting on #T5: the owner to answer", "same output line as /ticket wait");
    x = await cli(r, sid, "log", "waiting: lowercase is a plain log");
    assert.equal(x.code, 0, x.stderr);
    assert.match(x.stdout, /^logged on/);
    assert.equal(cacheOf(r.root, sid).waiting, null);
    assert.ok(eventsOf(r.root).some((e) => e.kind === "log"));
  });

  await t("wait: no open ticket is the same 409 as log (cache cleared, exit 1); slow and down behave like log", async () => {
    const r = repo(CFG);
    let x = await cli(r, "wt2", "wait", "a build");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /no open ticket/);
    assert.equal(cacheOf(r.root, "wt2").waiting ?? null, null);
    const run = (kind) => cliMain(["wait", "a build", "--session", "wt3", "--cwd", r.root], { env: r.env, call: () => ({ kind, status: null, body: null }) });
    seedCache(r, "wt3", { ticket: { task_ref: "#T5" }, desk: { up: true } });
    x = run("slow");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /timed out after 45 s/);
    assert.equal(cacheOf(r.root, "wt3").waiting ?? null, null, "a wait that did not reach the desk is not cached");
    x = run("down");
    assert.equal(x.code, 1);
    assert.match(x.stderr, /not reachable/);
    assert.equal(cacheOf(r.root, "wt3").waiting ?? null, null);
    const seen = [];
    cliMain(["wait", "a build", "--session", "wt3", "--cwd", r.root], { env: r.env, call: (tg, m, pth, b, o) => { seen.push(o); return { kind: "slow", status: null, body: null }; } });
    assert.ok(seen.length && seen.every((o) => o.hardMs === CLI_HARD_MS));
  });

  await t("wait: the heartbeat nudge and the Stop block are suppressed while waiting; a bound write clears the wait and they resume; log, done and a new bind also clear it", async () => {
    const r = repo({ ...CFG, tickets: "block" });
    seedCache(r, "wt4", { ticket: { task_ref: "#T5" }, lastLogAt: at(0).toISOString(), writesSinceLog: 3, waiting: { since: at(0).toISOString(), on: "ci" } });
    assert.equal(beat(r, "wt4", 120), null, "no nudge while waiting");
    assert.equal(hookRun({ cwd: r.root, session_id: "wt4", hook_event_name: "Stop" }).out, null, "no Stop block while waiting");
    const posted = desk.calls.length;
    assert.equal((await edit(r, "wt4")).deny, undefined);
    const c = cacheOf(r.root, "wt4");
    assert.equal(c.waiting, null);
    assert.equal(c.writesSinceLog, 4);
    assert.equal(desk.calls.length, posted, "the write posts nothing to the desk");
    assert.ok(beat(r, "wt4", 121), "nudge resumes");
    assert.equal(hookRun({ cwd: r.root, session_id: "wt4", hook_event_name: "Stop" }).out.decision, "block");
    // log, done, new bind
    for (const [sid, args] of [["wt5", ["log", "did it"]], ["wt6", ["done"]], ["wt7", ["T9"]], ["wt8", ["new", "Another"]]]) {
      await cli(r, sid, "T5");
      await cli(r, sid, "wait", "ci");
      assert.ok(cacheOf(r.root, sid).waiting, `${sid} waiting`);
      const x = await cli(r, sid, ...args);
      assert.equal(x.code, 0, x.stderr);
      assert.equal(cacheOf(r.root, sid).waiting, null, `${args[0]} clears the wait`);
    }
    await cli(r, "wt9", "T5");
    await cli(r, "wt9", "wait", "ci");
    await cli(r, "wt9", "T5");
    assert.ok(cacheOf(r.root, "wt9").waiting, "binding the same task again is a no-op and keeps the wait");
  });
  await t("wait --owner: posts 'WAITING: owner: <question>' and prints the owner line; a reason already starting Owner: is not double-prefixed", async () => {
    const r = repo(CFG);
    const sid = "wo1";
    await cli(r, sid, "T5");
    let x = await cli(r, sid, "wait", "--owner", "pick", "A", "or", "B?");
    assert.equal(x.code, 0, x.stderr);
    assert.equal(x.stdout.trim(), "waiting on the owner for #T5: pick A or B?");
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T5", text: "WAITING: owner: pick A or B?" });
    assert.equal(cacheOf(r.root, sid).waiting.on, "owner: pick A or B?");
    x = await cli(r, sid, "wait", "--owner", "Owner: already prefixed");
    assert.equal(x.code, 0, x.stderr);
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T5", text: "WAITING: Owner: already prefixed" });
    assert.equal(x.stdout.trim(), "waiting on the owner for #T5: already prefixed");
    x = await cli(r, sid, "wait", "owner: typed without the flag");
    assert.deepEqual(desk.log.at(-1), { task_ref: "#T5", text: "WAITING: owner: typed without the flag" });
    assert.match(x.stdout, /^waiting on the owner for #T5: typed without the flag/);
    x = await cli(r, sid, "wait", "a build");
    assert.equal(x.stdout.trim(), "waiting on #T5: a build", "plain wait is unchanged");
    assert.equal(desk.log.at(-1).text, "WAITING: a build");
    x = await cli(r, sid, "wait", "--owner");
    assert.equal(x.code, 2, "--owner without a question is a usage error");
  });

  await t("show: syncs the cached wait from the desk's waiting fields (on, off) and leaves it when the fields are absent", async () => {
    const r = repo(CFG);
    const sid = "wsync1";
    await cli(r, sid, "T5");
    await cli(r, sid, "wait", "a build"); // local wait
    const tk = desk.tickets.get(sid);
    let x = await cli(r, sid);
    assert.equal(cacheOf(r.root, sid).waiting.on, "a build", "an older desk (no fields) leaves the cached flag as it is");
    assert.match(x.stdout, /waiting on: a build/);
    tk.waiting = false; // desk ended the wait (later log or a commit naming the task)
    x = await cli(r, sid);
    assert.equal(cacheOf(r.root, sid).waiting, null, "desk says not waiting: cache follows");
    assert.doesNotMatch(x.stdout, /waiting on:/);
    tk.waiting = true; tk.waiting_on = "owner: which plan?"; tk.waiting_since = "2026-02-02T10:00:00Z";
    x = await cli(r, sid);
    assert.deepEqual(cacheOf(r.root, sid).waiting, { since: "2026-02-02T10:00:00Z", on: "owner: which plan?" });
    assert.match(x.stdout, /waiting on: owner: which plan\? \(since 2026-02-02T10:00:00Z\)/);
    delete tk.waiting; delete tk.waiting_on; delete tk.waiting_since;
    await cli(r, sid);
    assert.equal(cacheOf(r.root, sid).waiting.on, "owner: which plan?", "absent fields keep the synced flag");
  });
} finally {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${n} tickets checks passed`);
