import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { callText, contactsText, findText, openText, ownerSender, readText, selfSender, sendText } from "./peers.chat.actions.ts";
import { stateManagers } from "./peers.directory.ts";
import { openPeersDb } from "./peers.db.ts";
import { RelayError, type PeersCtx } from "./peers.relay.ts";

// The chat verbs of `claude-manager peers`: contacts, find, call, open, send, read (a manager's) and post (a person's, the owner's).

export const CHAT_VERBS = new Set(["contacts", "find", "call", "open", "send", "read", "post"]);

export const CHAT_USAGE = `  peers contacts                      Devices -> projects -> managers (this device and linked ones).
  peers find [text] [--no-refresh]    Find managers by device, project, name or task.
  peers call <manager>                Ask the other device's host for its identity card (no model is woken).
  peers open <manager>... --text <text> [--title <text>]   Start a thread with one or more managers and send the first message.
  peers send <id> --text <text>       Write in a thread as this manager. A thread pauses after 20 automatic turns until a person posts.
  peers read [id]             The messages of a thread, or the list of threads.
  peers post <id> --text <text>       (owner only) Write as a person: joins the thread and resumes a paused one.
  <manager> is its address (device:project), its name, or part of either.`;

const OPTIONS = { text: { type: "string" }, title: { type: "string" }, "no-refresh": { type: "boolean", default: false } } as const;
const need = (v: string | undefined, what: string): string => v ?? (() => { throw new CliError(`peers: expected ${what}\n${CHAT_USAGE}`); })();

/** Runs one chat verb; a relay that is down becomes a plain sentence. */
export async function runChat(verb: string, args: string[], ctx: PeersCtx = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const db = openPeersDb(ctx.dir);
  const managers = stateManagers();
  try {
    const caller = callerOf();
    const asManager = () => selfSender(ctx, managers, caller.id);
    const who = () => (caller.agent ? asManager() : ownerSender(ctx)); // the owner's own terminal speaks as a person
    let out: string;
    if (verb === "contacts") out = await contactsText(ctx, db, managers);
    else if (verb === "find") out = await findText(ctx, db, managers, await who(), positionals.join(" "), !values["no-refresh"]);
    else if (verb === "call") out = await callText(ctx, db, managers, await who(), need(positionals.join(" ") || undefined, "<manager>"));
    else if (verb === "open") out = await openText(ctx, db, managers, await who(), positionals, need(values.text, "--text"), values.title ?? "");
    else if (verb === "send") out = await sendText(ctx, db, await asManager(), need(positionals[0], "<thread>"), need(values.text, "--text"));
    else if (verb === "post") out = await sendText(ctx, db, await ownerSender(ctx), need(positionals[0], "<thread>"), need(values.text, "--text"));
    else out = await readText(ctx, db, positionals[0] ?? "");
    console.log(out);
    return 0;
  } catch (err) {
    if (err instanceof RelayError) throw new CliError(`peers: ${err.message}`, 1, err.kind === "unreachable" ? "server" : "conflict");
    throw err;
  } finally {
    db.close();
  }
}
