#!/usr/bin/env node
// Heartbeat sender (BETA, docs/heartbeat.md, D090). Run ONLY through the sanctioned wrapper, which injects the token:
//   node maple-secret.mjs run --env HEARTBEAT_TOKEN=<credential> -- node send.mjs      (stdin: {"url":..., "payload":{...}})
// The token comes ONLY from the env var HEARTBEAT_TOKEN; this file never touches the credential store. POSTs the payload
// with `Authorization: Bearer <token>`. Prints {"status":<http status>} on stdout.
// Exit 0 = 2xx, 3 = non-2xx HTTP answer, 4 = network error / timeout, 5 = bad input or no token.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedUrl } from "./lib.mjs";

export const TOKEN_ENV = "HEARTBEAT_TOKEN";
export const TIMEOUT_MS = 2500;

/** The request to send, or null when url / token / payload are unusable. */
export function buildRequest({ url, payload }, env = process.env) {
  const token = env[TOKEN_ENV];
  if (!token || !isAllowedUrl(url) || !payload || typeof payload !== "object") return null;
  return { url, init: { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(payload) } };
}

/** Returns { code, status? }. Never throws. */
export async function send(input, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const req = buildRequest(input ?? {}, env);
  if (!req || typeof fetchImpl !== "function") return { code: 5 };
  try {
    const res = await fetchImpl(req.url, { ...req.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { code: res.ok ? 0 : 3, status: res.status };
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
    const r = await send(input);
    if (r.status !== undefined) process.stdout.write(JSON.stringify({ status: r.status }) + "\n");
    process.exitCode = r.code;
  });
}
