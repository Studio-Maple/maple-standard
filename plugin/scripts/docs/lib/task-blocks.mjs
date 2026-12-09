/**
 * task-blocks.mjs - write the list-valued fields of a task (`ask:` options, `steps:` items) into the ledger text (#T22).
 * Shape (the one check-ledger.mjs parses and the real ledgers use): `  ask:` then `    - <label> — <detail>` lines.
 * Pure: returns new text; an existing block of the same key is replaced, other fields and blocks stay verbatim.
 */
const taskRe = (ref) => new RegExp(`^- \\[[^\\]]+\\] \\*\\*${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `);
const keyOf = (line) => /^(?: {2,}|\t+)([^:\s][^:]*):(?:\s.*)?$/.exec(line)?.[1] ?? null;
const isItem = (line) => /^[ \t]+- /.test(line);
const RECOMMENDED = /\s*\(recommended\)\s*/gi;

/** Options for `ask:`: first one is the recommended answer and gets a trailing "(recommended)" (any other marker is dropped). */
export function askLines(options) {
  return options.map((o, i) => `    - ${o.replace(RECOMMENDED, " ").replace(/\s+/g, " ").trim()}${i === 0 ? " (recommended)" : ""}`);
}

/** Replace or add the `key:` block (`  key:` + `    - item` lines) of task `ref`. @param {string[]} items already-formatted `    - ...` lines */
export function setTaskBlock(text, ref, key, itemLines) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r\n|\n/);
  const start = lines.findIndex((l) => taskRe(ref).test(l));
  if (start === -1) throw new Error(`task ${ref} not found in tasks ledger`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^- \[[^\]]+\] /.test(lines[i])) { end = i; break; }
  const at = lines.findIndex((l, i) => i > start && i < end && !isItem(l) && keyOf(l) === key);
  if (at !== -1) { let to = at + 1; while (to < end && isItem(lines[to])) to++; lines.splice(at, to - at); end -= to - at; }
  let insert = start + 1;
  while (insert < end && (keyOf(lines[insert]) !== null || isItem(lines[insert]))) insert++;
  lines.splice(insert, 0, `  ${key}:`, ...itemLines);
  return lines.join(eol);
}
