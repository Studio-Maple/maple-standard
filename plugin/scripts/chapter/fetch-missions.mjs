#!/usr/bin/env node
// Open-missions fetcher for the PreCompact checkpoint (docs/chapter-end.md). Run ONLY through the sanctioned wrapper, which
// injects the token:  node maple-secret.mjs run --env DESK_TOKEN=<credential> -- node fetch-missions.mjs   (stdin: {"api": "http://127.0.0.1:..."})
// The token comes ONLY from the env var DESK_TOKEN; this file never touches the credential store. GETs
// <api>/v1/missions?status=<open statuses> from a LOOPBACK desk only and prints {"items":[{id,title,status}]}.
// Exit 0 = ok, 3 = non-2xx, 4 = network error / timeout, 5 = bad input or no token.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const TOKEN_ENV = "DESK_TOKEN";
export const OPEN_STATUSES = "proposed,queued,running,blocked,review";
export const TIMEOUT_MS = 1800;

/** Loopback http(s) only: a checkpoint hook must never send a bearer token off the machine. */
export function isLoopbackApi(s) {
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export function buildRequest({ api }, vars = process.env) {
  const token = vars[TOKEN_ENV];
  if (!token || !isLoopbackApi(api)) return null;
  const url = `${String(api).replace(/\/+$/, "")}/v1/missions?status=${OPEN_STATUSES}&limit=50`;
  return { url, init: { headers: { authorization: `Bearer ${token}` } } };
}

/** Returns { code, items? }. Never throws. */
export async function fetchMissions(input, { vars = process.env, fetchImpl = globalThis.fetch } = {}) {
  const req = buildRequest(input ?? {}, vars);
  if (!req || typeof fetchImpl !== "function") return { code: 5 };
  try {
    const res = await fetchImpl(req.url, { ...req.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { code: 3 };
    const body = await res.json();
    const items = (Array.isArray(body?.items) ? body.items : []).slice(0, 50).map((m) => ({
      id: String(m?.id ?? "").slice(0, 80),
      title: String(m?.title ?? "").slice(0, 160),
      status: String(m?.status ?? "").slice(0, 20),
    }));
    return { code: 0, items };
  } catch {
    return { code: 4 };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", async () => {
    let input = null;
    try {
      input = JSON.parse(buf);
    } catch {
      /* bad input -> code 5 */
    }
    const r = await fetchMissions(input);
    if (r.items) process.stdout.write(JSON.stringify({ items: r.items }) + "\n");
    process.exitCode = r.code;
  });
}
