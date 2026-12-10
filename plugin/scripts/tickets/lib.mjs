// Shared plumbing for session tickets (docs/session-tickets.md): config, repo/desk resolution, the per-session cache,
// events and the desk call. Filesystem only for everything on the hook hot path (no git spawn, no network); the desk
// is reached ONLY through the maple-secret wrapper + client.mjs, so this file never touches a credential.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectConfig } from "../../hooks/guards/project.mjs";
import { readDesk, resolveIntent } from "../docs/lib/intent.mjs";

const SECRET = fileURLToPath(new URL("../secrets/maple-secret.mjs", import.meta.url));
const CLIENT = fileURLToPath(new URL("./client.mjs", import.meta.url));
export const TOKEN_ENV = "MAPLELENS_WRITE_TOKEN";
export const MODES = ["off", "warn", "block"];
export const DEFAULT_MODE = "warn";
export const EVENTS_FILE = ".maple/ticket-events.jsonl";
export const CACHE_DIR = ".maple/tickets";
export const DEFAULT_HEARTBEAT_MIN = 50;
export const BIND_HINT = 'Bind this session to a board task first: /ticket T### or /ticket new "title"';

const real = (p) => { try { return realpathSync.native(p); } catch { return p; } };
const norm = (p) => real(resolve(p)).replace(/\\/g, "/").replace(/\/+$/, "");
const lc = (p) => (process.platform === "win32" || process.platform === "darwin" ? norm(p).toLowerCase() : norm(p));
export const isUnder = (child, parent) => {
  const c = lc(child);
  const p = lc(parent);
  return c === p || c.startsWith(p + "/");
};

/** The main checkout (parent of the git common dir) found from the filesystem alone; null outside a repo. */
export function mainRootFs(cwd) {
  let dir = resolve(cwd || process.cwd());
  for (;;) {
    const dot = join(dir, ".git");
    if (existsSync(dot)) {
      try {
        if (statSync(dot).isDirectory()) return dir;
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, "utf8"));
        if (!m) return dir;
        const gitdir = resolve(dir, m[1].trim());
        let common = resolve(gitdir, "..", "..");
        try {
          common = resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim());
        } catch {
          /* default layout: <common>/worktrees/<name> */
        }
        return dirname(common);
      } catch {
        return dir;
      }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Ticket settings for `cwd`, or null when the project has no maple.config.json or tickets are "off". */
export function loadTickets(cwd) {
  const pc = projectConfig(cwd);
  if (!pc.root || !pc.cfg) return null;
  const mw = pc.cfg.maplework && typeof pc.cfg.maplework === "object" ? pc.cfg.maplework : {};
  const mode = MODES.includes(mw.tickets) ? mw.tickets : DEFAULT_MODE;
  if (mode === "off") return null;
  const main = mainRootFs(cwd) ?? pc.root;
  return {
    mode,
    top: pc.root,
    main,
    heartbeatMs: (Number.isFinite(mw.heartbeatMinutes) && mw.heartbeatMinutes >= 1 ? mw.heartbeatMinutes : DEFAULT_HEARTBEAT_MIN) * 60000,
    tokenRef: typeof mw.writeTokenRef === "string" && mw.writeTokenRef.trim() ? mw.writeTokenRef.trim() : null,
    eventsPath: resolve(main, EVENTS_FILE),
  };
}

const isLoopback = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(x.hostname);
  } catch {
    return false;
  }
};

const registryEntries = (env) => {
  const file = env.MAPLE_DESKS_JSON || resolve(env.LOCALAPPDATA || "", "MapleLens", "desks.json");
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const entries = Array.isArray(data) ? data : data.desks ?? data.entries ?? Object.values(data);
    return Array.isArray(entries) ? entries.filter((e) => e?.kind === "local" && typeof e.stateDir === "string" && typeof e.apiUrl === "string" && isLoopback(e.apiUrl)) : [];
  } catch {
    return [];
  }
};
const entryRoot = (e) => dirname(dirname(resolve(e.stateDir)));
const entryUrl = (e) => e.apiUrl.replace(/\/+$/, "");
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The board source key a desk uses for an app: lowercase letters and digits only ("Smart Memorial" -> "smartmemorial"). */
export const appKey = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The local desk whose project root is `main`: { apiUrl, tenant, app, root } or null (no match, unreadable file, or a non-loopback url). */
export function resolveDesk(main, env = process.env) {
  for (const e of registryEntries(env)) if (lc(entryRoot(e)) === lc(main)) return { apiUrl: entryUrl(e), tenant: e.tenant ?? null, app: e.app ?? null, root: entryRoot(e) };
  return null;
}

/**
 * The desk that serves this project, from files only (desks registry + each desk's .maplelens/desk.json):
 *   1. a desk of its own (registry entry rooted at the project's main checkout) always wins; token ref = maplework.writeTokenRef
 *      if set, else that desk's `localWriteCredential`;
 *   2. else a shared desk: one whose `floor.sources[]` lists this project (a source with its own `api` is skipped), matched by intent folder (resolveIntent), by the
 *      source's projectDir, or by app key = intent folder name. Token ref = that desk's `localWriteCredential`.
 * Returns { ok: true, apiUrl, tokenRef, shared, appKey } or { ok: false, reason: "no-desk" | "no-token", intentFolder }.
 */
export function resolveServing(cfg, env = process.env) {
  const intent = resolveIntent(cfg.main);
  const intentFolder = intent ? basename(intent.dir) : null;
  const own = resolveDesk(cfg.main, env);
  if (own) {
    const dj = readDesk(own.root);
    const tokenRef = cfg.tokenRef ?? str(dj?.localWriteCredential);
    if (!tokenRef) return { ok: false, reason: "no-token", intentFolder };
    return { ok: true, apiUrl: own.apiUrl, tokenRef, shared: false, appKey: appKey(dj?.app ?? own.app) || null };
  }
  for (const e of registryEntries(env)) {
    const root = entryRoot(e);
    const dj = readDesk(root);
    const sources = Array.isArray(dj?.floor?.sources) ? dj.floor.sources : [];
    for (const s of sources) {
      if (str(s?.api)) continue; // a source with its own api has its own desk: this desk does not serve it
      const folder = str(s?.intentFolder);
      const sameIntent = intent && str(s?.intentRepo) && folder && lc(resolve(root, s.intentRepo, folder)) === lc(intent.dir);
      const sameDir = str(s?.projectDir) && lc(resolve(root, s.projectDir)) === lc(cfg.main);
      const sameApp = intentFolder && appKey(s?.app) === appKey(intentFolder);
      if (!(sameIntent || sameDir || sameApp) || !appKey(s?.app)) continue;
      const tokenRef = str(dj?.localWriteCredential);
      if (!tokenRef) return { ok: false, reason: "no-token", intentFolder };
      return { ok: true, apiUrl: entryUrl(e), tokenRef, shared: true, appKey: appKey(s.app) };
    }
  }
  return { ok: false, reason: "no-desk", intentFolder };
}

/** Adds `app` to a desk call: a query param on GET, a body field on POST. No app = the call means the desk's own source. */
export function withApp(method, path, body, app) {
  if (!app) return [path, body];
  if (method === "GET") return [`${path}${path.includes("?") ? "&" : "?"}app=${encodeURIComponent(app)}`, body];
  return [path, { ...(body ?? {}), app }];
}

const safe = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
export const cachePath = (main, sessionId) => resolve(main, CACHE_DIR, `${safe(sessionId)}.json`);
const EMPTY = () => ({ ticket: null, writesSinceLog: 0, lastLogAt: null, lastNudgeAt: null, ownerWait: null, waiting: null, desk: null });

export function readCache(main, sessionId) {
  try {
    const c = JSON.parse(readFileSync(cachePath(main, sessionId), "utf8"));
    return { ...EMPTY(), ...c, writesSinceLog: Number(c.writesSinceLog) || 0 };
  } catch {
    return EMPTY();
  }
}

export function writeCache(main, sessionId, cache, now = new Date()) {
  const p = cachePath(main, sessionId);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...cache, sessionId, updatedAt: now.toISOString() }));
  renameSync(tmp, p);
}

export function logEvent(cfg, ev, now = new Date()) {
  try {
    mkdirSync(dirname(cfg.eventsPath), { recursive: true });
    appendFileSync(cfg.eventsPath, JSON.stringify({ ts: now.toISOString(), ...ev }) + "\n");
  } catch (e) {
    process.stderr.write(`tickets: could not write events (${e?.message ?? e})\n`);
  }
}

/**
 * One desk call through the sanctioned wrapper. Never throws. Returns
 * { kind: "ok"|"http"|"old"|"down"|"slow"|"no-credential", status, body }:
 * ok = 2xx; http = other status (body carries {error,message}); old = 404 on /v1/tickets* (desk not restarted on newer code);
 * down = the desk did not answer (network error / its own request timeout); slow = OUR spawn cap fired before the wrapper
 * finished (a busy machine: the credential read alone can take 10 s+), which says nothing about the desk;
 * no-credential = the credential ref is not stored.
 * `hardMs` caps the whole spawn (wrapper start included); default timeoutMs + 2500. Hot-path callers set it tight.
 */
export function callDesk({ apiUrl, tokenRef }, method, path, body, { timeoutMs = 1500, hardMs, env = process.env, spawn = spawnSync, timeoutKind = false } = {}) {
  const args = [SECRET, "run", "--env", `${TOKEN_ENV}=${tokenRef}`, "--", process.execPath, CLIENT, "--url", apiUrl, "--method", method, "--path", path, "--timeout", String(timeoutMs)];
  const r = spawn(process.execPath, args, { input: body === undefined ? "" : JSON.stringify(body), encoding: "utf8", timeout: hardMs ?? timeoutMs + 2500, windowsHide: true, env });
  if (r.error) return { kind: r.error.code === "ETIMEDOUT" ? "slow" : "down", status: null, body: null };
  if (r.status === 2) return { kind: "no-credential", status: null, body: null };
  if (r.status === 6) return { kind: timeoutKind ? "timeout" : "down", status: null, body: null }; // request sent, no answer in time: only callers that ask (non-idempotent writes) see it apart from "down"
  if (r.status !== 0) return { kind: r.status === 5 ? "no-credential" : "down", status: null, body: null };
  let out;
  try {
    out = JSON.parse(String(r.stdout).trim().split("\n").pop());
  } catch {
    return { kind: "down", status: null, body: null };
  }
  const status = Number(out.status) || 0;
  if (status >= 200 && status < 300) return { kind: "ok", status, body: out.body };
  if (status === 404 && path.startsWith("/v1/tickets")) return { kind: "old", status, body: out.body };
  return { kind: "http", status, body: out.body };
}

export const taskRefOf = (v) => {
  const m = /^#?T?(\d+)$/i.exec(String(v ?? "").trim());
  return m ? `#T${Number(m[1])}` : null;
};
