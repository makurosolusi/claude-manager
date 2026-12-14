import { CliError } from "../cli.error.ts";
import { readStdin } from "../commands/hook.stdin.ts";
import { callerOf } from "../control/control.caller.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { createTgApi } from "../telegram/telegram.api.ts";
import { TELEGRAM_NODE_SECRET, TgApiError, type TgApi } from "../telegram/telegram.types.ts";
import { readRole } from "./nodes.role.ts";
import { checkNodeLink } from "./nodes.telegram.ts";

// `nodes telegram-link` / `telegram-unlink` on a node: the laptop sends its bot token and the paired owner's ids over ssh
// on stdin (never argv) so this node can reach the owner while the laptop is offline (send-only, nodes.telegram.ts). The
// link goes to the host-only vault entry. Owner-only: an agent here is refused and the agent gate denies both verbs
// everywhere. Output is JSON without the token; every error has it replaced by "[token]".

/** Most bytes read from stdin: a link is a few hundred. */
const STDIN_MAX_BYTES = 4096;
/** getMe gets this long before the node counts Telegram as unreachable (the link is still stored). */
const GETME_TIMEOUT_MS = 10_000;
/** getMe codes that mean the token itself is wrong or revoked. */
const REFUSED = new Set([401, 404]);

export const TELEGRAM_LINK_USAGE = [
  "  nodes telegram-link                                               (owner only; reads the laptop's Telegram link JSON from stdin)",
  "  nodes telegram-unlink                                             (owner only; removes it)",
].join("\n");

/** Seams tests replace. */
export interface TelegramLinkDeps {
  read: () => Promise<string>;
  store: (value: string) => Promise<void>;
  remove: () => Promise<boolean>;
  apiFor: (token: string) => TgApi;
  print: (line: string) => void;
}
const DEFAULTS: TelegramLinkDeps = {
  read: () => readStdin(STDIN_MAX_BYTES),
  store: (v) => storeSecret(TELEGRAM_NODE_SECRET, v, { note: "Telegram send-only link, set by the laptop" }),
  remove: () => removeSecret(TELEGRAM_NODE_SECRET),
  apiFor: (t) => createTgApi(t),
  print: (l) => console.log(l),
};

function guard(verb: string, positionals: string[]): void {
  if (callerOf().agent) throw new CliError(`nodes ${verb} is owner-only: the laptop sets it from Settings › Telegram`, 1, "conflict");
  if (positionals.length) throw new CliError(`nodes ${verb} takes no arguments${verb === "telegram-link" ? ": the link comes on stdin, never in argv" : ""}`);
}

/** True when Telegram answered getMe for this bot; false when it could not be reached. A refusal throws. */
async function botAnswers(api: TgApi, botId: number): Promise<boolean> {
  let me: { id?: unknown; is_bot?: unknown };
  try {
    me = await api.call<{ id?: unknown; is_bot?: unknown }>("getMe", {}, GETME_TIMEOUT_MS);
  } catch (err) {
    if (err instanceof TgApiError && REFUSED.has(err.code)) throw new CliError(`nodes telegram-link: Telegram refused the token (${err.code}); nothing stored`, 1, "invalid");
    // 429, 5xx or a non-JSON (proxy) reply says nothing about the token: nothing stored, the laptop applies again later
    if (err instanceof TgApiError) throw new CliError(`nodes telegram-link: Telegram did not answer properly (${err.code}); nothing stored, try again`, 1, "server");
    return false; // network: the laptop is told reachable:false and the link is kept for when the network is back
  }
  if (me?.id !== botId || me.is_bot !== true) throw new CliError("nodes telegram-link: the token belongs to another bot; nothing stored", 1, "invalid");
  return true;
}

/** Reads the link from stdin, checks it with getMe and stores it in the vault. Prints {"stored":true,"reachable":bool}. */
export async function runTelegramLink(positionals: string[], deps: TelegramLinkDeps = DEFAULTS): Promise<number> {
  guard("telegram-link", positionals);
  if (!readRole()) throw new CliError("nodes telegram-link: this machine is not a node (no role record); run `nodes join` first", 1, "conflict");
  const raw = await deps.read();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError("nodes telegram-link: stdin is not JSON; nothing stored"); // the parser's message may quote the input
  }
  const link = checkNodeLink(parsed);
  if (typeof link === "string") throw new CliError(`nodes telegram-link: ${link}; nothing stored`);
  const hide = (s: string) => s.replaceAll(link.token, "[token]");
  try {
    const reachable = await botAnswers(deps.apiFor(link.token), link.botId);
    await deps.store(JSON.stringify(link));
    deps.print(JSON.stringify({ stored: true, reachable }));
    return 0;
  } catch (err) {
    if (err instanceof CliError) throw new CliError(hide(err.message), err.exitCode, err.reason, err.code);
    throw new CliError(`nodes telegram-link: could not store the link in the vault: ${hide(err instanceof Error ? err.message : String(err))}`);
  }
}

/** Removes this node's Telegram link. Prints {"removed":bool}. */
export async function runTelegramUnlink(positionals: string[], deps: TelegramLinkDeps = DEFAULTS): Promise<number> {
  guard("telegram-unlink", positionals);
  let removed: boolean;
  try {
    removed = await deps.remove();
  } catch (err) {
    throw new CliError(`nodes telegram-unlink: could not remove the link from the vault: ${err instanceof Error ? err.message : String(err)}`);
  }
  deps.print(JSON.stringify({ removed }));
  return 0;
}
