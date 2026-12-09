// trivy-image: images are prepared in parallel (bounded, default 3), trivy scans never overlap, findings keep the
// configured image order. docker and trivy are fake bash scripts on PATH; no Docker, no network.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { trivyImage, IMAGE_CONCURRENCY_DEFAULT } from "./trivy-image.mjs";
import { runChecks } from "./check-runner.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok - " + name); };
const base = mkdtempSync(join(tmpdir(), "predeploy-trivy-"));
const bin = join(base, "bin");
mkdirSync(bin);
const LOG = join(base, "events.log");
const posix = (p) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

// Fake docker: `pull <ref>` sleeps for the seconds in the ref's tag (fake/a:2 -> 2 s); a tag of `fail` fails the pull;
// `b<N>_<s>` / `after<N>` are latches (see the script) so no assertion depends on real durations on a loaded machine.
writeFileSync(join(bin, "docker"), `#!/bin/bash
now() { date +%s%3N; }
wait_for() { for _ in $(seq 1 1200); do [ "$(grep -c "^$1 " "$FAKE_LOG")" -ge "$2" ] && return; sleep 0.05; done; }
case "$1" in
  image) [ "$2" = inspect ] && exit 1; exit 0 ;;
  pull) ref="\${@: -1}"; tag="\${ref##*:}"; echo "pull-start $ref $(now)" >> "$FAKE_LOG"
        [ "$tag" = fail ] && { echo "pull access denied" >&2; exit 1; }
        case "$tag" in
          # b<N>_<s>: barrier. Wait (up to 60 s) until N pulls have started, then hold s seconds: width is proven by what ran together, not by racing sleeps.
          b*_*) n="\${tag#b}"; n="\${n%%_*}"; hold="\${tag#*_}"; wait_for pull-start "$n"; sleep "$hold" ;;
          # after<N>: wait until N trivy scans have finished (ordering by sequencing, not by a head start).
          after*) wait_for scan-end "\${tag#after}" ;;
          *) sleep "$tag" ;;
        esac
        echo "pull-end $ref $(now)" >> "$FAKE_LOG"; exit 0 ;;
  save) echo tarball > "$3"; exit 0 ;;
esac
exit 0
`);
// Fake trivy: logs scan start/end, takes 0.3 s, writes a report with one CVE named after the image.
writeFileSync(join(bin, "trivy"), `#!/bin/bash
now() { date +%s%3N; }
while [ $# -gt 0 ]; do case "$1" in --input) in="$2"; shift ;; -o) out="$2"; shift ;; esac; shift; done
in="\${in//\\\\//}"; name=$(basename "$in" .tar); name=\${name#image-}
echo "scan-start $name $(now)" >> "$FAKE_LOG"; sleep 0.3
printf '{"Results":[{"Target":"%s (debian 12)","Vulnerabilities":[{"VulnerabilityID":"CVE-%s","PkgName":"libc","InstalledVersion":"1","Severity":"HIGH"}]}]}' "$in" "$name" > "$out"
echo "scan-end $name $(now)" >> "$FAKE_LOG"
`);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.FAKE_LOG = posix(LOG);

const fakeResolve = (name) => ({ name, mode: "native", version: "fake", bin: name });
const run = async (images, extra = {}) => {
  const outDir = join(base, "out-" + Math.random().toString(36).slice(2));
  mkdirSync(outDir);
  writeFileSync(LOG, "");
  const t0 = Date.now();
  const r = await trivyImage({ images, ...extra }, { resolveTool: fakeResolve, docker: true, outDir, scanRoot: base, sha: "b".repeat(40) });
  const events = readFileSync(LOG, "utf8").split(/\r?\n/).filter(Boolean).map((l) => { const [ev, who, at] = l.split(" "); return { ev, who, at: Number(at) }; });
  return { ...r, wall: Date.now() - t0, events, outDir };
};
const spans = (events, kind) => {
  const m = new Map();
  for (const e of events) if (e.ev.startsWith(kind)) m.set(e.who, { ...(m.get(e.who) || {}), [e.ev.endsWith("start") ? "s" : "e"]: e.at });
  return [...m.values()];
};
const anyOverlap = (xs) => xs.some((a, i) => xs.some((b, j) => i < j && a.s < b.e && b.s < a.e));
const IMGS = (tags) => tags.map((tag, i) => ({ name: "img" + "abcd"[i], ref: `fake/img${"abcd"[i]}:${tag}` }));

await t("default: images are prepared 3 at a time (pulls overlap)", async () => {
  assert.equal(IMAGE_CONCURRENCY_DEFAULT, 3);
  const r = await run(IMGS(["b3_0", "b3_0", "b3_0"])); // each pull waits for all three to have started
  assert.deepEqual(r.findings.filter((f) => !f.imageFinding), [], JSON.stringify(r.findings));
  assert.ok(anyOverlap(spans(r.events, "pull")), "pulls overlap");
  // Width, not wall clock: a wall-time bound failed on a loaded machine (9.3 s for three 2 s pulls).
  const p = spans(r.events, "pull");
  assert.equal(Math.max(...p.map((a) => p.filter((b) => b.s <= a.s && a.s < b.e).length)), 3, "all three pulls were live at once");
});

await t("trivy scans never overlap (single-writer cache), and findings keep the configured image order", async () => {
  const r = await run(IMGS(["after2", 0, 0])); // the first image's pull ends only after the other two have been scanned
  assert.equal(anyOverlap(spans(r.events, "scan")), false, "scans overlapped");
  const scanOrder = r.events.filter((e) => e.ev === "scan-start").map((e) => e.who);
  assert.equal(scanOrder[scanOrder.length - 1], "imga", "the slow first image was scanned last");
  assert.deepEqual(r.findings.map((f) => f.image), ["imga", "imgb", "imgc"]);
  assert.deepEqual(r.findings.map((f) => f.id), ["CVE-imga", "CVE-imgb", "CVE-imgc"]);
  assert.ok(r.findings.every((f) => f.imageFinding && f.location === "image-" + f.image + ".tar (debian 12)"), JSON.stringify(r.findings[0]));
});

await t("options.concurrency bounds the prepare width (1 = serial pulls)", async () => {
  const r = await run(IMGS([0.5, 0.5, 0.5]), { concurrency: 1 });
  assert.equal(anyOverlap(spans(r.events, "pull")), false);
  const r2 = await run(IMGS(["b2_1", "b2_1", "b2_1", "b2_1"]), { concurrency: 2 }); // the first two wait for each other, so 2 are live for sure
  const p = spans(r2.events, "pull");
  const maxLive = Math.max(...p.map((a) => p.filter((b) => b.s <= a.s && a.s < b.e).length));
  assert.equal(maxLive, 2);
});

await t("an invalid options.concurrency is a misconfigured finding, not a silent default", async () => {
  for (const c of [0, 2.5, "3", 99]) {
    const r = await run(IMGS([0]), { concurrency: c });
    assert.equal(r.findings[0].id, "misconfigured", String(c));
  }
});

await t("one failing image does not disturb the others; tarballs are removed; per-image timing is noted", async () => {
  const r = await run(IMGS([0.2, "fail", 0.2]));
  assert.deepEqual(r.findings.map((f) => `${f.image}:${f.id}`), ["imga:CVE-imga", "imgb:image-pull-failed", "imgc:CVE-imgc"]);
  assert.ok(!existsSync(join(r.outDir, "image-imga.tar")) && !existsSync(join(r.outDir, "image-imgc.tar")));
  assert.match(r.notes[0], /3 image\(s\), 3 prepared at a time/);
  assert.match(r.notes[1], /^imga: prepare \d+s, scan \d+s/);
});

await t("a separate trivy-using check (trivy-fs and the like) never overlaps a trivy-image scan: one process-wide lock", async () => {
  const outDir = join(base, "out-cross");
  mkdirSync(outDir);
  writeFileSync(LOG, "");
  const p = posix(outDir);
  const FS = { id: "trivy-fs-like", command: `trivy image --input ${p}/image-fscheck.tar -o ${p}/fs.json`, tools: ["trivy"] };
  const TI = { id: "trivy-images", preset: "trivy-image", options: { images: IMGS([0.2, 0.2, 0.2]) } };
  const ctx = { resolveTool: fakeResolve, docker: true, root: base, outDir, scanRoot: base, scanRootPosix: posix(base), sha: "c".repeat(40) };
  const { results } = await runChecks([TI, FS, { ...FS, id: "trivy-fs-2", command: FS.command.replace("fscheck", "fscheck2").replace("fs.json", "fs2.json") }], { concurrency: 3 }, ctx);
  assert.deepEqual(results[0].findings.map((f) => f.id), ["CVE-imga", "CVE-imgb", "CVE-imgc"]);
  const events = readFileSync(LOG, "utf8").split(/\r?\n/).filter(Boolean).map((l) => { const [ev, who, at] = l.split(" "); return { ev, who, at: Number(at) }; });
  const scans = spans(events, "scan");
  assert.equal(scans.length, 5, JSON.stringify(events));
  assert.equal(anyOverlap(scans), false, "two trivy processes ran at once");
});

rmSync(base, { recursive: true, force: true });
console.log(`\n${n} trivy-image tests passed`);
