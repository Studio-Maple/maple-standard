#!/usr/bin/env node
// Desk client for session tickets (docs/session-tickets.md). Run ONLY through the sanctioned wrapper, which injects the token:
//   node maple-secret.mjs run --env MAPLELENS_WRITE_TOKEN=<ref> -- node client.mjs --url <desk> --method GET|POST --path /v1/tickets/... [--timeout ms]
// JSON body on stdin (POST). The token comes ONLY from the env var MAPLELENS_WRITE_TOKEN; it is never printed.
// Stdout: one line {"status":<http status>,"body":<parsed json or null>}. Exit 0 = got an HTTP answer, 4 = network error, 6 = no answer inside --timeout, 5 = bad input / no token.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith("--") || argv[i + 1] === undefined) return null;
    o[argv[i].slice(2)] = argv[i + 1];
  }
  return o;
}

/** Returns { code, status?, body? }. Never throws. */
export async function request(opts, stdin, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const token = env.MAPLELENS_WRITE_TOKEN;
  let u;
  try {
    u = new URL(opts?.url);
  } catch {
    return { code: 5 };
  }
  const method = String(opts?.method ?? "").toUpperCase();
  const path = String(opts?.path ?? "");
  if (!token || u.protocol !== "http:" || !LOOPBACK.includes(u.hostname) || !["GET", "POST"].includes(method) || !path.startsWith("/v1/tickets") || typeof fetchImpl !== "function") return { code: 5 };
  const timeout = Math.min(Math.max(Number(opts.timeout) || 1500, 200), 40000);
  const init = { method, headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout) };
  if (method === "POST") {
    init.headers["content-type"] = "application/json";
    init.body = stdin && stdin.trim() ? stdin : "{}";
  }
  try {
    const res = await fetchImpl(new URL(path, u.origin).href, init);
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    return { code: 0, status: res.status, body };
  } catch (err) {
    return { code: err?.name === "TimeoutError" || err?.name === "AbortError" ? 6 : 4 }; // 6 = the desk was reached or tried, but did not answer inside --timeout
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (buf += c));
  process.stdin.on("end", async () => {
    const opts = parseArgs(process.argv.slice(2));
    const r = opts ? await request(opts, buf) : { code: 5 };
    if (r.status !== undefined) process.stdout.write(JSON.stringify({ status: r.status, body: r.body }) + "\n");
    process.exitCode = r.code;
  });
}
