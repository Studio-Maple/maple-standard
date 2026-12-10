/**
 * headers-live.mjs - the seconds-long live header check (#T33): the missing-security-header findings ZAP's PASSIVE rules would
 * raise on a target's own URL, found before the long ZAP run instead of at its end. Part of the live "blockers first" half.
 *
 * It never replaces ZAP and never clears debt: a clean pass here just means ZAP still runs (and stays the authority); nothing is
 * recorded. The rule is "never block where the full ZAP run would be green": when unsure, nothing is flagged.
 *
 * Rules implemented (ONLY ones whose trigger conditions are established):
 *   10035  Strict-Transport-Security Header Not Set   (risk Low)
 *     Conditions, from ZAP's StrictTransportSecurityScanRule (zap-extensions, pscanrules), read 2026-12-10:
 *       - the request was HTTPS ("No point reporting missing for non-SSL resources");
 *       - the response has no Strict-Transport-Security header at all;
 *       - unless the alert threshold is LOW (ASSUMPTION: this gate's passive-scan config does not set a threshold, so ZAP's default
 *         applies), a 3xx response is exempt when its Location is relative, or is https on the same host AND port as the request.
 *         A 3xx with an absolute Location elsewhere (e.g. http://) is NOT exempt, and is flagged. A 3xx whose Location is missing
 *         or unparseable is not flagged here (ZAP would report it, but we are not certain of its parsing, so we stay silent).
 *       - no content-type, body or other status-code condition exists in that rule.
 *       - ADDED HERE (not a ZAP condition): only a 2xx/3xx probe response is judged. A 4xx/5xx may be a bot-protection challenge to this
 *         non-browser client, which is not what ZAP sees, so it is left to the ZAP run (a note, never a finding).
 *     Other HSTS variants ZAP has (e.g. a present-but-weak header) are out of scope: this only flags the header being absent.
 *
 * Deliberately NOT implemented (trigger conditions not established with confidence here): 10020 anti-clickjacking, 10021
 * X-Content-Type-Options, 10038 CSP not set, 10037/10036/10063 and every other passive rule. They depend on content type, status
 * and ZAP-version-specific conditions, and a false positive here blocks a production deploy.
 *
 * IDENTITY AND EXCEPTIONS: the finding is ZAP's (check live-scan, id zap-10035, severity low) with the normalised target URL
 * (new URL(url).href) as location. ZAP's own location is instances[0].uri, ANY crawled URL on the host, which this check cannot
 * predict, so an exception written for the ZAP finding may be scoped somewhere this finding would not match. Therefore, whenever ANY
 * live allowlist entry or valid decision entry for this rule exists on the target's host (hostHasException), this check raises
 * NOTHING and leaves the verdict to the ZAP run. It only reads the exception files: it never marks an entry used or unused.
 *
 * Scope: one anonymous GET per target, with the same policy as the reachability probe (probeTarget: redirect "manual", 15s
 * timeout, the configured user agent). Targets with configured auth headers are skipped: an anonymous request would see the
 * Access wall, not the app ZAP scans. Targets whose URL ZAP's context excludes are skipped too.
 */
import { loadAllowlist } from "./allowlist.mjs";
import { loadDecisions } from "./decisions.mjs";
import { checkTargets, probeTarget } from "./targetcheck.mjs";

export const HSTS_RULE = "10035";
export const HSTS_NAME = "Strict-Transport-Security Header Not Set";
const HSTS_ID = `zap-${HSTS_RULE}`;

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
  if (!(status >= 200 && status <= 399)) return null; // 4xx/5xx may be a bot challenge: ZAP's view could differ; never flag
  if (status >= 300) {
    const exempt = redirectExempt(url, get(headers, "location"));
    if (exempt !== false) return null; // exempt, or unsure: never flag
  }
  const href = new URL(url).href;
  return { check: "live-scan", id: HSTS_ID, severity: "low", message: `${HSTS_NAME} (1 instance)`, location: href, uris: [href] };
}

/** "excluded" (ZAP does not scan this URL), "unevaluable" (a context pattern this pre-check cannot compile, e.g. Java-only syntax), or "". */
function exclusion(ls, t) {
  try {
    const path = new URL(t.url).pathname;
    if ((ls.callOriginationExcludes || []).some((re) => new RegExp(re).test(path))) return "excluded";
    return [...(t.excludeRegexes || []), ...(ls.extraExcludes || [])].some((re) => new RegExp(re).test(t.url)) ? "excluded" : "";
  } catch { return "unevaluable"; }
}

const lc = (x) => String(x).toLowerCase();
/** Pure: could an exception location/scope `loc` apply to a ZAP finding on `host`? URL: same hostname. Bare: contains / is contained in the host, or is path-only. */
function locOnHost(loc, host) {
  const s = String(loc ?? "").trim();
  if (!s) return true; // no location: applies to every URL
  try { const u = new URL(s); if (/^https?:$/.test(u.protocol)) return lc(u.hostname) === lc(host); } catch { /* bare value */ }
  const l = lc(s);
  return l.startsWith("/") || l.includes(lc(host)) || lc(host).includes(l);
}

/**
 * Read-only: does a live allowlist entry or a valid decision entry for this rule exist on `host`? Mirrors the liveness rules of
 * applyAllowlist (valid unexpired date, reason, owner) and applyDecisions (not expired, usable scope); an expired entry does not
 * count. A rule-wide decision (scope "*") counts too. Reads files only: nothing is marked used or unused.
 */
export function hostHasException(root, pd, host, today = new Date()) {
  const iso = today.toISOString().slice(0, 10);
  const al = loadAllowlist(root, pd.allowlist);
  const a = al.entries.some((e) => e && e.check === "live-scan" && e.id === HSTS_ID && /^\d{4}-\d{2}-\d{2}$/.test(String(e.expires)) && new Date(e.expires + "T23:59:59Z") >= today && e.reason && e.owner && locOnHost(e.location, host));
  if (a) return true;
  const dl = loadDecisions(root, pd.decisions);
  return dl.entries.some((e) => e && typeof e === "object" && e.scanner === "live-scan" && (e.rule === HSTS_ID || e.rule === HSTS_RULE) && typeof e.scope === "string" && e.scope.trim()
    && !(typeof e.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.expires) && iso > e.expires)
    && (e.scope === "*" || locOnHost(e.scope.split("#")[0], host)));
}

/**
 * Run the header check. Returns { findings, notes }. A network error (after the reachability probe's one retry) or an edge error
 * page is NOT a header finding: it becomes the same blocking `target-down:<id>` finding the reachability probe raises.
 * `hasException(host)` -> true makes the check defer to ZAP for that host (see IDENTITY AND EXCEPTIONS).
 */
export async function liveHeaders(ls, { fetchImpl = globalThis.fetch, hasException = () => false } = {}) {
  const findings = [];
  const notes = [];
  let checked = 0;
  for (const t of ls.targets) {
    if ((t.headers || []).length) { notes.push(`live headers: target ${t.id} skipped (auth headers configured; an anonymous GET would see the Access wall)`); continue; }
    if (!/^https:/i.test(t.url)) { notes.push(`live headers: target ${t.id} skipped (plain HTTP: ZAP's HSTS rule only applies to HTTPS responses)`); continue; }
    const ex = exclusion(ls, t);
    if (ex === "excluded") { notes.push(`live headers: target ${t.id} skipped (its URL is excluded from the ZAP context)`); continue; }
    if (ex === "unevaluable") { notes.push(`live headers: target ${t.id}: could not evaluate the ZAP context pattern in this pre-check; left to the ZAP run`); continue; }
    const opts = { fetchImpl, userAgent: ls.userAgent };
    let r = await probeTarget(t.url, opts);
    if (r.error) r = await probeTarget(t.url, opts);
    // Same classification, same finding shape as the reachability probe: a down / walled response is not a header verdict.
    const reach = await checkTargets({ ...ls, targets: [t] }, { probe: async () => r });
    if (reach.findings.length) { findings.push(...reach.findings); continue; }
    checked++;
    const f = hstsFinding({ url: t.url, status: r.status, headers: r.headers });
    if (!f) {
      if (get(r.headers, "strict-transport-security") === null && !(r.status >= 200 && r.status <= 399)) notes.push(`live headers: target ${t.id} answered HTTP ${r.status} (possibly a bot challenge); rule ${HSTS_RULE} left to the ZAP run`);
      continue;
    }
    const host = new URL(t.url).hostname;
    if (hasException(host)) notes.push(`live headers: ${HSTS_RULE} on ${host} has an exception; left to the ZAP run`);
    else findings.push(f);
  }
  notes.push(`live headers: ${checked} target(s) checked for rule ${HSTS_RULE} (HSTS not set)`);
  return { findings, notes };
}
