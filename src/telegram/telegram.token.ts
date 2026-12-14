import { createHash } from "node:crypto";
import { CliError } from "../cli.error.ts";
import { pickBackend, type Backend } from "../secrets/secrets.backend.ts";
import { scrub } from "../secrets/secrets.run.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import type { TelegramToken, TokenDeps } from "./telegram.contracts.ts";
import type { PairingNotify, PairingService } from "./telegram.pairing.ts";
import { type BotInfo, TELEGRAM_TOKEN_RE, TELEGRAM_TOKEN_SECRET, TgApiError, type TgApi, type TokenState } from "./telegram.types.ts";

/** getMe gets this long to answer before the token is reported as "network". */
export const GETME_TIMEOUT_MS = 10_000;
/** A secret store that does not answer in this time (a Keychain prompt) counts as unreadable. */
export const TOKEN_READ_TIMEOUT_MS = 3_000;
/** A short notice to the old chat gets this long. */
const NOTICE_TIMEOUT_MS = 5_000;
const TOKEN_STATES: readonly TokenState[] = ["missing", "ok", "dead", "unreadable"];
/** Which token Telegram refused, kept with the dead state (`dead:<fp>`) so a replaced value clears it, also across restarts. */
const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 16);
const QUOTES = `"'\`“”‘’<>`;
const ANCHORED_RE = new RegExp(`^${TELEGRAM_TOKEN_RE.source}$`);

export interface TokenServiceDeps extends TokenDeps {
  /** The secret store; default the platform's. */
  backend?: Backend;
  pairing: Pick<PairingService, "owner" | "reset">;
  notify: PairingNotify;
}

interface GetMe { id: number; is_bot: boolean; first_name: string; username?: string }

/**
 * The bot token from a paste: surrounding spaces and quotes go; text with exactly one token in it (BotFather's whole
 * reply) yields that token. Throws a CliError that never repeats the paste.
 */
export function cleanToken(raw: string): string {
  let t = raw.trim();
  while (t.length && QUOTES.includes(t[0]!) && QUOTES.includes(t.at(-1)!)) t = t.slice(1, -1).trim();
  if (ANCHORED_RE.test(t)) return t;
  const found = [...raw.matchAll(new RegExp(TELEGRAM_TOKEN_RE.source, "g"))].map((m) => m[0]);
  if (new Set(found).size === 1) return found[0]!;
  throw new CliError(found.length
    ? "The pasted text holds more than one bot token; paste only the one BotFather gave you."
    : "That does not look like a bot token: it is digits, a colon, then 35 letters, digits, _ or - (for example 123456789:AA…).", 1, "invalid", "telegram-token-format");
}

/** getMe with the timeout; errors are CliErrors with a machine code and no token in them. */
async function getMe(api: TgApi, token: string): Promise<BotInfo> {
  let me: GetMe;
  try {
    me = await api.call<GetMe>("getMe", {}, GETME_TIMEOUT_MS);
  } catch (err) {
    if (err instanceof TgApiError && err.code === 401) throw new CliError("Telegram refused this token: it is wrong or was revoked. Copy it again from BotFather (/token).", 1, "invalid", "telegram-token-refused");
    if (err instanceof TgApiError && err.code === 404) throw new CliError("Telegram does not know this token: it is malformed. Copy it again from BotFather.", 1, "invalid", "telegram-token-malformed");
    const why = scrub(err instanceof Error ? err.message : String(err), token);
    throw new CliError(`Could not reach Telegram to check the token: ${why}`, 1, "server", "telegram-network");
  }
  if (!me || !me.is_bot || !Number.isSafeInteger(me.id) || !me.username) throw new CliError("Telegram answered getMe without a bot identity.", 1, "server", "telegram-network");
  return { id: me.id, username: me.username, name: me.first_name };
}

/** The bot token service; the value never leaves the host process and is never returned or logged. */
export function createTokenService(deps: TokenServiceDeps): TelegramToken {
  const { store, apiFor, pairing, notify } = deps;
  const backend = () => deps.backend ?? pickBackend();
  const setState = (s: TokenState) => store.set("tokenState", s);
  /** Fingerprint of the token last read or set in this process. */
  let current: string | null = null;

  const read = async (): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), TOKEN_READ_TIMEOUT_MS); });
    try {
      const v = await Promise.race([backend().read(TELEGRAM_TOKEN_SECRET), timeout]);
      if (v === "timeout") { setState("unreadable"); return null; }
      const t = v?.trim() || null;
      if (!t) {
        setState("missing");
        return null;
      }
      current = fingerprint(t);
      const was = store.get("tokenState") ?? "";
      // Still dead only while it is the same value Telegram refused; a new one (CLI `secret set`) is tried again.
      if (!(was === "dead" || was === `dead:${current}`)) setState("ok");
      return t;
    } catch (err) {
      setState("unreadable"); // the backend's error is already scrubbed of values; the dashboard shows the state
      notify.os("Telegram", `The bot token could not be read from the secret store: ${(err as Error).message}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  /** Tells the paired chat through `api`; a failure is raised as an OS notification instead. */
  const tellOld = async (api: TgApi | null, chatId: number, text: string) => {
    if (!api) return notify.os("Telegram", "Could not tell the previously paired Telegram chat: the old token is not readable.");
    try {
      await api.call("sendMessage", { chat_id: chatId, text }, NOTICE_TIMEOUT_MS);
    } catch (err) {
      notify.os("Telegram", `Could not tell the previously paired Telegram chat: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return {
    state() {
      const s = store.get("tokenState")?.replace(/^dead:.*/, "dead");
      return TOKEN_STATES.includes(s as TokenState) ? (s as TokenState) : "missing";
    },
    read,
    async set(raw) {
      const token = cleanToken(raw);
      const api = apiFor(token);
      const bot = await getMe(api, token);
      const oldToken = await read();
      const oldBot = Number(store.get("botId")) || null;
      const owner = pairing.owner();
      const sameBot = oldBot === bot.id;
      if (owner && oldToken !== token) {
        const text = sameBot ? "claude-manager: the bot token was replaced in the dashboard." : "claude-manager: the bot was replaced in the dashboard; this chat is no longer paired.";
        await tellOld(sameBot ? api : oldToken ? apiFor(oldToken) : null, owner.chatId, text);
      }
      await storeSecret(TELEGRAM_TOKEN_SECRET, token, { note: `Telegram bot @${bot.username}`, backend: backend() });
      current = fingerprint(token);
      if (!sameBot) {
        pairing.reset();
        store.setOffset(0);
      }
      store.set("botId", String(bot.id));
      store.set("botUsername", bot.username);
      store.set("botName", bot.name);
      setState("ok");
      if (oldToken !== token) notify.os("Telegram", sameBot ? `Bot token replaced for @${bot.username}.` : `Telegram bot set to @${bot.username}${owner ? "; pair again" : ""}.`);
      return bot;
    },
    async remove() {
      const owner = pairing.owner();
      const token = await read();
      if (owner) await tellOld(token ? apiFor(token) : null, owner.chatId, "claude-manager: the bot token was removed in the dashboard; this chat gets no more messages.");
      const removed = await removeSecret(TELEGRAM_TOKEN_SECRET, backend());
      pairing.reset();
      store.setOffset(0);
      for (const k of ["botId", "botUsername", "botName"] as const) store.set(k, null);
      setState("missing");
      if (removed) notify.os("Telegram", "The Telegram bot token was removed.");
      return removed;
    },
    markDead() {
      store.set("tokenState", current ? `dead:${current}` : "dead");
    },
  };
}
