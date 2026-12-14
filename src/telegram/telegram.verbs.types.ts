import type { BotInfo, TokenState } from "./telegram.types.ts";

/** What the dashboard shows about the Telegram channel; times are ISO strings. */
export interface TelegramStatus {
  tokenState: TokenState;
  bot: BotInfo | null;
  owner: { id: number; name: string; username: string | null } | null;
  /** The open pairing offer; `candidate` = who sent the code and waits for the owner's confirmation (H3). */
  pair: { link: string; expiresAt: string; candidate: { name: string; username: string | null } | null } | null;
  lastPollAt: string | null;
  /** Another getUpdates client (or a webhook) holds the bot. */
  conflict: boolean;
  afk: boolean;
  testAt: string | null;
  /** Manager that receives owner messages: the pinned one (setting `telegram.managerId`) and the one in use now. */
  target: { pinned: string | null; resolved: string | null };
}

type Empty = Record<string, never>;

/**
 * Telegram host verbs; `HostVerbs` extends this. Owner-only: agents and workers get a policy deny on every one (H3).
 * Errors: 400 bad token, 404 no candidate or no owner, 409 not paired or token missing, 502 Telegram unreachable.
 */
export interface TelegramVerbs {
  "telegram.status": { args: Empty; result: TelegramStatus };
  /** Validates with getMe and stores it; never echoes the token. */
  "telegram.token.set": { args: { token: string }; result: { bot: BotInfo } };
  "telegram.token.remove": { args: Empty; result: { removed: boolean } };
  /** Opens a new pairing offer. */
  "telegram.pair": { args: Empty; result: TelegramStatus };
  /** The owner confirms the candidate in the dashboard. */
  "telegram.pair.confirm": { args: Empty; result: TelegramStatus };
  "telegram.unpair": { args: Empty; result: TelegramStatus };
  "telegram.test": { args: Empty; result: { messageId: number } };
  "telegram.afk": { args: { on: boolean }; result: TelegramStatus };
}

/** Every Telegram verb, for `HOST_VERBS`. */
export const TELEGRAM_VERBS = [
  "telegram.status", "telegram.token.set", "telegram.token.remove", "telegram.pair", "telegram.pair.confirm", "telegram.unpair", "telegram.test", "telegram.afk",
] as const satisfies readonly (keyof TelegramVerbs)[];
