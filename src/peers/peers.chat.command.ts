import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { callText, contactsText, findText, ownerSender, readText, sendText } from "./peers.chat.actions.ts";
import { terminalSender } from "./peers.chat.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { AUTO_TURN_LIMIT, AUTO_TURN_SLOW, type LocalManager } from "./peers.chat.types.ts";
import { managerHandle, stateManagers } from "./peers.directory.ts";
import { openPeersDb } from "./peers.db.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { ctxDir, RelayError, type PeersCtx } from "./peers.relay.ts";

// The chat verbs of `claude-manager peers`: contacts, find, call, read for anyone, and post for the owner (as a person).
// A manager writes with its tools (peer_open, peer_send), never with this command: see MANAGER_ONLY.

export const CHAT_VERBS = new Set(["contacts", "find", "call", "open", "send", "read", "post"]);

export const CHAT_USAGE = `  peers contacts                      Devices -> projects -> managers (this device and linked ones).
  peers find [text] [--no-refresh]    Find managers by device, project, name or task.
  peers call <manager>                Ask the other device's host for its identity card (no model is woken).
  peers read [id] [--all]             The messages of a thread, or the list of threads. --all (owner only) also shows the messages of
                                      other devices that were not passed on to a manager.
  peers post <id> --text <text>       (owner only) Write as a person: joins the thread and resumes a paused one.
  <manager> is its address (device:project), its name, or part of either. Managers open threads and write with the
  peer_open and peer_send tools; a thread slows down after ${AUTO_TURN_SLOW} messages in a row that no person wrote,
  and stops after ${AUTO_TURN_LIMIT} until a person posts.`;

/**
 * Why `open` and `send` are not command-line verbs: a command learns who runs it from environment variables the caller can
 * set, so any session could write as another manager (or, with the variables cleared, as the owner). The MCP tools instead run in
 * a server the host started for that one manager with its id fixed in a config file the manager cannot write.
 */
export const MANAGER_ONLY = new Set(["open", "send"]);

const OPTIONS = { text: { type: "string" }, "no-refresh": { type: "boolean", default: false }, all: { type: "boolean", default: false } } as const;
const need = (v: string | undefined, what: string): string => v ?? (() => { throw new CliError(`peers: expected ${what}\n${CHAT_USAGE}`); })();

/**
 * The handle of the manager running `peers read`, so a message the owner redirected to it shows (the wake text points managers
 * here). It comes from the session's environment, which a session could set to another manager's id: at worst it then reads a
 * message the owner already let through to a manager of this same device. Every other gate (waiting, rejected, never queued) holds.
 */
export async function cliReader(ctx: PeersCtx, managers: readonly LocalManager[], env: Record<string, string | undefined> = process.env): Promise<string | undefined> {
  const id = env[HOST_SESSION_ENV];
  const m = id ? managers.find((x) => x.id === id) : undefined;
  return m ? managerHandle((await ensureIdentity(ctxDir(ctx))).deviceId, m.label) : undefined;
}

/** Runs one chat verb; a relay that is down becomes a plain sentence. */
export async function runChat(verb: string, args: string[], ctx: PeersCtx = {}): Promise<number> {
  if (MANAGER_ONLY.has(verb)) throw new CliError(`peers ${verb} is for managers and runs only as their tool (peer_${verb}): a command cannot tell which manager runs it. The owner writes with \`peers post\`.`, 1, "conflict");
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const db = openPeersDb(ctx.dir);
  const managers = stateManagers();
  try {
    const asker = async () => terminalSender(await ensureIdentity(ctxDir(ctx)));
    let out: string;
    if (verb === "contacts") out = await contactsText(ctx, db, managers);
    else if (verb === "find") out = await findText(ctx, db, managers, await asker(), positionals.join(" "), !values["no-refresh"]);
    else if (verb === "call") out = await callText(ctx, db, managers, await asker(), need(positionals.join(" ") || undefined, "<manager>"));
    else if (verb === "post") out = await sendText(ctx, db, await ownerSender(ctx), need(positionals[0], "<id>"), need(values.text, "--text"));
    else {
      if (values.all && callerOf().agent) throw new CliError("peers read --all is for the owner's own terminal; a manager reads with its peer_read tool (all: true) once the owner asked for it", 1, "conflict");
      out = await readText(ctx, db, positionals[0] ?? "", await cliReader(ctx, managers), { all: values.all });
    }
    console.log(out);
    return 0;
  } catch (err) {
    if (err instanceof RelayError) throw new CliError(`peers: ${err.message}`, 1, err.kind === "unreachable" ? "server" : "conflict");
    throw err;
  } finally {
    db.close();
  }
}
