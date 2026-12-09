#!/usr/bin/env node
// Boot check (docs/boot-resume.md, D097). A scheduled Claude Desktop task calls it to know whether to send the PM resume notices.
//   node boot-check.mjs [--dir <state folder>]
// Prints `NOTIFY <bootAt>` once per boot marker (and sets notified:true so it never repeats), otherwise `OK`.
// Exit 0, 2 bad arguments, 1 when the marker cannot be updated (prints ERROR, never a repeating NOTIFY).
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootDir, parseArgs, readJson, statePath, writeJson } from "./lib.mjs";

const USAGE = "usage: boot-check.mjs [--dir <state folder>]";

/** Returns { line, code }. */
export function check(opts) {
  const file = statePath(bootDir(opts.dir));
  const s = readJson(file);
  if (!s || s.notified !== false || typeof s.bootAt !== "string" || !s.bootAt) return { line: "OK", code: 0 };
  try {
    writeJson(file, { ...s, notified: true });
  } catch {
    return { line: "ERROR could not update the boot marker", code: 1 };
  }
  return { line: `NOTIFY ${s.bootAt}`, code: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { opts, error } = parseArgs(process.argv.slice(2), { valued: ["--dir"] });
  if (error) { console.error(`boot-check: ${error}\n${USAGE}`); process.exit(2); }
  if (opts.help) { console.log(`${USAGE}\nPrints "NOTIFY <bootAt>" (once) when an unnotified boot marker exists, else "OK".`); process.exit(0); }
  const r = check(opts);
  console.log(r.line);
  process.exitCode = r.code;
}
