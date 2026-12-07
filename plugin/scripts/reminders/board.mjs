// Optional hook-out (BETA, behind `proactivity.board`): POST a new reminder to the planning board as a mission.
// The write token comes ONLY from the env var MAPLELENS_WRITE_TOKEN (injected at runtime by maple-secret); no
// credential file is ever read. Missing env var, bad url or any failure = skip silently (fail open).
export const TOKEN_ENV = "MAPLELENS_WRITE_TOKEN";

/** The request that would be sent, or null when the board is not usable (no/invalid url, no token). */
export function boardRequest(reminder, board, env = process.env) {
  const token = env[TOKEN_ENV];
  if (!token || !board || typeof board.url !== "string") return null;
  let base;
  try {
    base = new URL(board.url);
  } catch {
    return null;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && local)) return null;
  const url = `${base.href.replace(/\/+$/, "")}/v1/missions`;
  const body = {
    title: reminder.what,
    due: reminder.due,
    source: "maple-standard/proactivity",
    reminderId: reminder.id,
    sessionId: reminder.sessionId ?? null,
    cwd: reminder.cwd ?? null,
  };
  return { url, init: { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) } };
}

export async function postToBoard(reminder, board, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  try {
    const req = boardRequest(reminder, board, env);
    if (!req || typeof fetchImpl !== "function") return false;
    const res = await fetchImpl(req.url, { ...req.init, signal: AbortSignal.timeout(4000) });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}
