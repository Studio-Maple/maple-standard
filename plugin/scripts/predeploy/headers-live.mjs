/**
 * headers-live.mjs - the seconds-long live header check (#T33): the missing-security-header findings ZAP's PASSIVE rules would
 * raise on a target's own URL, found before the long ZAP run instead of at its end. Part of the live "blockers first" half.
 *
 * It never replaces ZAP and never clears debt: a clean pass here just means ZAP still runs (and stays the authority); nothing is
 * recorded. A finding here uses the SAME identity as the ZAP finding that parsers.mjs "zap-json" produces for the same alert
 * (check `live-scan`, id `zap-<pluginid>`, severity from ZAP's risk, location = a URL on that host), so the allowlist / decision
 * entry written for the ZAP finding suppresses this one identically and no second exception is ever needed.
 *
 * Rules implemented (ONLY ones whose trigger conditions are established; when unsure, nothing is flagged):
 *   10035  Strict-Transport-Security Header Not Set   (risk Low)
 *     Conditions, from ZAP's StrictTransportSecurityScanRule (zap-extensions, pscanrules), read 2026-12-10:
 *       - the request was HTTPS ("No point reporting missing for non-SSL resources");
 *       - the response has no Strict-Transport-Security header at all;
 *       - unless the alert threshold is LOW (ASSUMPTION: this gate's passive-scan config does not set a threshold, so ZAP's default
 *         applies), a 3xx response is exempt when its Location is relative, or is https on the same host AND port as the request.
 *         A 3xx with an absolute Location elsewhere (e.g. http://) is NOT exempt, and is flagged. A 3xx whose Location is missing
 *         or unparseable is not flagged here (ZAP would report it, but we are not certain of its parsing, so we stay silent).
 *       - no content-type, body or other status-code condition exists in that rule.
 *     Other HSTS variants ZAP has (e.g. a present-but-weak header) are out of scope: this only flags the header being absent.
 *
 * Deliberately NOT implemented (trigger conditions not established with confidence here): 10020 anti-clickjacking, 10021
 * X-Content-Type-Options, 10038 CSP not set, 10037/10036/10063 and every other passive rule. They depend on content type, status
 * and ZAP-version-specific conditions, and a false positive here blocks a production deploy.
 *
 * Scope: one anonymous GET per target, with the same policy as the reachability probe (probeTarget: redirect "manual", 15s
 * timeout, the configured user agent). Targets with configured auth headers are skipped: an anonymous request would see the
 * Access wall, not the app ZAP scans. Targets whose URL ZAP's context excludes are skipped too.
 */
import { checkTargets, probeTarget } from "./targetcheck.mjs";

export const HSTS_RULE = "10035";
export const HSTS_NAME = "Strict-Transport-Security Header Not Set";

const get = (headers, name) => {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const k = Object.keys(headers).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? null : String(headers[k]);
};

/**
 * Pure: is a 3xx response exempt from rule 10035 (default threshold)? Returns true (exempt), false (ZAP reports it) or null (unsure).
 */
function redirectExempt(url, location) {
  if (!location) return null;
  let loc;
  try { loc = new URL(location, "http://relative.invalid/"); } catch { return null; }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(location)) return true; // relative reference (ZAP: redirUri.isRelativeURI())
  const src = new URL(url);
  const port = (u) => u.port || (u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "");
  return loc.protocol === "https:" && loc.hostname.toLowerCase() === src.hostname.toLowerCase() && port(loc) === port(src);
}

/** Pure: the 10035 finding for one HTTPS response, or null. Same shape as the zap-json parser output (+ check "live-scan"). */
export function hstsFinding({ url, status, headers }) {
  if (!/^https:/i.test(url)) return null;
  if (get(headers, "strict-transport-security") !== null) return null;
  if (status >= 300 && status <= 399) {
    const exempt = redirectExempt(url, get(headers, "location"));
    if (exempt !== false) return null; // exempt, or unsure: never flag
  }
  return { check: "live-scan", id: `zap-${HSTS_RULE}`, severity: "low", message: `${HSTS_NAME} (1 instance)`, location: url, uris: [url] };
}

/** Is this target outside what ZAP scans (the no-PSTN guard and the configured excludes)? Invalid regexes are treated as excluded (no flag). */
function excluded(ls, t) {
  try {
    const path = new URL(t.url).pathname;
    if ((ls.callOriginationExcludes || []).some((re) => new RegExp(re).test(path))) return true;
    return [...(t.excludeRegexes || []), ...(ls.extraExcludes || [])].some((re) => new RegExp(re).test(t.url));
  } catch { return true; }
}

/**
 * Run the header check. Returns { findings, notes }. A network error (after the reachability probe's one retry) or an edge error
 * page is NOT a header finding: it becomes the same blocking `target-down:<id>` finding the reachability probe raises.
 */
export async function liveHeaders(ls, { fetchImpl = globalThis.fetch } = {}) {
  const findings = [];
  const notes = [];
  let checked = 0;
  for (const t of ls.targets) {
    if ((t.headers || []).length) { notes.push(`live headers: target ${t.id} skipped (auth headers configured; an anonymous GET would see the Access wall)`); continue; }
    if (!/^https:/i.test(t.url)) { notes.push(`live headers: target ${t.id} skipped (plain HTTP: ZAP's HSTS rule only applies to HTTPS responses)`); continue; }
    if (excluded(ls, t)) { notes.push(`live headers: target ${t.id} skipped (its URL is excluded from the ZAP context)`); continue; }
    const opts = { fetchImpl, userAgent: ls.userAgent };
    let r = await probeTarget(t.url, opts);
    if (r.error) r = await probeTarget(t.url, opts);
    // Same classification, same finding shape as the reachability probe: a down / walled response is not a header verdict.
    const reach = await checkTargets({ ...ls, targets: [t] }, { probe: async () => r });
    if (reach.findings.length) { findings.push(...reach.findings); continue; }
    checked++;
    const f = hstsFinding({ url: t.url, status: r.status, headers: r.headers });
    if (f) findings.push(f);
  }
  notes.push(`live headers: ${checked} target(s) checked for rule ${HSTS_RULE} (HSTS not set)`);
  return { findings, notes };
}
