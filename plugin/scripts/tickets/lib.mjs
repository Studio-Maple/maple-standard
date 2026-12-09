// Shared plumbing for session tickets (docs/session-tickets.md): config, repo/desk resolution, the per-session cache,
// events and the desk call. Filesystem only for everything on the hook hot path (no git spawn, no network); the desk
// is reached ONLY through the maple-secret wrapper + client.mjs, so this file never touches a credential.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { projectConfig } from "../../hooks/guards/project.mjs";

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

/** The local desk whose project root is `main`: { apiUrl } or null (no match, unreadable file, or a non-loopback url). */
export function resolveDesk(main, env = process.env) {
  const file = env.MAPLE_DESKS_JSON || resolve(env.LOCALAPPDATA || "", "MapleLens", "desks.json");
  let entries;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    entries = Array.isArray(data) ? data : data.desks ?? data.entries ?? Object.values(data);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  for (const e of entries) {
    if (e?.kind !== "local" || typeof e.stateDir !== "string" || typeof e.apiUrl !== "string") continue;
    if (lc(dirname(dirname(resolve(e.stateDir)))) === lc(main) && isLoopback(e.apiUrl)) return { apiUrl: e.apiUrl.replace(/\/+$/, ""), tenant: e.tenant ?? null };
  }
  return null;
}

const safe = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
export const cachePath = (main, sessionId) => resolve(main, CACHE_DIR, `${safe(sessionId)}.json`);
const EMPTY = () => ({ ticket: null, writesSinceLog: 0, lastLogAt: null, lastNudgeAt: null, ownerWait: null, desk: null });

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
 * { kind: "ok"|"http"|"old"|"down"|"no-credential", status, body }:
 * ok = 2xx; http = other status (body carries {error,message}); old = 404 on /v1/tickets* (desk not restarted on newer code);
 * down = unreachable / timed out; no-credential = the credential ref is not stored.
 * `hardMs` caps the whole spawn (wrapper start included); default timeoutMs + 2500. Hot-path callers set it tight.
 */
export function callDesk({ apiUrl, tokenRef }, method, path, body, { timeoutMs = 1500, hardMs, env = process.env } = {}) {
  const args = [SECRET, "run", "--env", `${TOKEN_ENV}=${tokenRef}`, "--", process.execPath, CLIENT, "--url", apiUrl, "--method", method, "--path", path, "--timeout", String(timeoutMs)];
  const r = spawnSync(process.execPath, args, { input: body === undefined ? "" : JSON.stringify(body), encoding: "utf8", timeout: hardMs ?? timeoutMs + 2500, windowsHide: true, env });
  if (r.error) return { kind: "down", status: null, body: null };
  if (r.status === 2) return { kind: "no-credential", status: null, body: null };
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
