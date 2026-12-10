#!/usr/bin/env node
// OWNER-ONLY: decide which Telegram accounts may approve for this project. docs/telegram-approvals.md
//
//   node maple-secret.mjs run --env MAPLE_APPROVAL_BOT_TOKEN=<Project>-Approval-Bot-Token -- node pair.mjs pair --label owner
//   node pair.mjs list
//   node pair.mjs remove --label <label>
//
// Run it in your own terminal, inside the project. `pair` prints a 6-digit code, waits (5 minutes) for a private
// message to the bot holding exactly that code, shows who sent it, and adds that account to
// <git-common-dir>/maple/approvals/approvers.json only after you type `yes` here. It needs an interactive terminal, and
// the PreToolUse hook denies every agent tool call that runs it or writes that file. Stop the approver process
// (bot.mjs) while pairing: two readers on one bot take each other's updates.
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { gitCommonDir } from "../predeploy/migration-approval.mjs";
import { LABEL_RE, alreadyRunning, lineWriter, otherInstance, ownerTerminalRefusal, printable, readApprovers, takeToken, telegramClient, writeApprovers } from "./lib.mjs";

const USAGE = "usage: node pair.mjs pair --label <label> | list | remove --label <label>   (label: a-z, 0-9 and -, up to 32 characters)";
export const PAIR_WAIT_MS = 5 * 60_000;

function labelOf(args) {
  const i = args.indexOf("--label");
  const label = i >= 0 ? args[i + 1] : args.find((a) => a.startsWith("--label="))?.slice(8);
  if (typeof label !== "string" || !LABEL_RE.test(label)) throw new Error("--label <label> is required");
  return label;
}

/**
 * The pairing conversation. `ask(question)` returns what the owner typed in the terminal.
 * @returns {Promise<number>} exit code; approvers.json is written only on 0
 */
export async function runPair({ commonDir, label, client, say, ask, now = () => Date.now(), code = String(randomInt(0, 1_000_000)).padStart(6, "0"), waitMs = PAIR_WAIT_MS, pollSeconds = 10 }) {
  if (!LABEL_RE.test(String(label))) { say(USAGE); return 2; }
  // skip whatever was sent to the bot before this code existed
  const last = await client.getUpdates(-1, 0);
  let offset = Array.isArray(last) && last.length ? last[last.length - 1].update_id + 1 : undefined;
  say(`Pairing approver "${label}".`);
  say(`From the Telegram account that should approve, send this code to the bot in a private chat: ${code}`);
  say(`Waiting up to ${Math.round(waitMs / 60_000)} minutes...`);
  const deadline = now() + waitMs;
  let found = null;
  while (!found && now() < deadline) {
    const updates = await client.getUpdates(offset, pollSeconds);
    for (const u of Array.isArray(updates) ? updates : []) {
      if (Number.isSafeInteger(u?.update_id)) offset = u.update_id + 1;
      const m = u?.message;
      if (found || !m || m.chat?.type !== "private" || typeof m.text !== "string" || m.text.trim() !== code) continue;
      if (!Number.isSafeInteger(m.from?.id) || m.from.is_bot || m.chat.id !== m.from.id) continue;
      found = m;
    }
  }
  if (offset !== undefined) { try { await client.getUpdates(offset, 0); } catch { /* confirming the offset is best effort */ } }
  if (!found) { say("No message with that code arrived in time; nothing written."); return 1; }
  const name = [found.from.first_name, found.from.last_name].map(printable).filter(Boolean).join(" ") || "(no name)";
  const user = found.from.username ? ` @${printable(found.from.username)}` : "";
  say("The code came from:");
  say(`  name       : ${name}${user}`);
  say(`  Telegram id: ${found.from.id}`);
  const answer = String(await ask(`Type yes to let this account approve as "${label}": `)).trim();
  if (answer !== "yes") { say("not confirmed; nothing written."); return 1; }
  const list = readApprovers(commonDir).filter((a) => a.label !== label && a.id !== found.from.id);
  list.push({ id: found.from.id, label, chatId: found.chat.id, addedAt: new Date(now()).toISOString() });
  writeApprovers(commonDir, list);
  say(`paired: ${label} = Telegram id ${found.from.id}. Approvers now: ${list.map((a) => a.label).join(", ")}.`);
  say("Restart the approver process (bot.mjs) so it loads the new list.");
  try { await client.sendMessage(found.chat.id, `You are now paired as approver "${label}". Approval requests for this project will arrive here.`); } catch { /* the pairing itself is done */ }
  return 0;
}

export async function main(argv, { stdin = process.stdin, env = process.env, cwd = process.cwd(), say = lineWriter(), fetch: fetchImpl = globalThis.fetch, ask } = {}) {
  const [sub, ...rest] = argv;
  if (!["pair", "list", "remove"].includes(sub)) { say(USAGE); return 2; }
  const refusal = ownerTerminalRefusal({ stdin, env });
  if (refusal) { say(refusal); return 1; }
  const commonDir = gitCommonDir(cwd);
  if (!commonDir) { say("refused: run this inside the project's git repository."); return 1; }

  if (sub === "list") {
    const list = readApprovers(commonDir);
    if (!list.length) say("no approver is paired for this project.");
    for (const a of list) say(`${a.label}  Telegram id ${a.id}  added ${a.addedAt}`);
    return 0;
  }
  let label;
  try { label = labelOf(rest); } catch (err) { say(`${err.message}\n${USAGE}`); return 2; }
  if (sub === "remove") {
    const list = readApprovers(commonDir);
    const kept = list.filter((a) => a.label !== label);
    if (kept.length === list.length) { say(`no approver "${label}".`); return 1; }
    writeApprovers(commonDir, kept);
    say(`removed ${label}. Restart the approver process (bot.mjs) so it loads the new list.`);
    return 0;
  }
  const other = otherInstance(commonDir);
  if (other) { say(alreadyRunning(other)); return 1; } // two readers on one bot take each other's updates
  const t = takeToken(env);
  if (t.error) { say(`refused: ${t.error}`); return 1; }
  const client = telegramClient({ token: t.token, fetch: fetchImpl });
  let rl;
  const question = ask ?? (async (q) => {
    say(q);
    rl = createInterface({ input: stdin });
    const [line] = await Promise.race([
      new Promise((resolve) => rl.once("line", (l) => resolve([l]))),
      new Promise((resolve) => rl.once("close", () => resolve([""]))),
    ]);
    return line;
  });
  try {
    return await runPair({ commonDir, label, client, say, ask: question });
  } catch (err) {
    say(`pairing failed: ${err.message}`);
    return 1;
  } finally {
    rl?.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { process.stderr.write(`${e?.message ?? e}\n`); process.exit(1); });
}
