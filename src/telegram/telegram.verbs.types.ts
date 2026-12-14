import type { BotInfo, TokenState } from "./telegram.types.ts";

/** What the dashboard shows about the Telegram channel; times are ISO strings. */
export interface TelegramStatus {
  tokenState: TokenState;
  bot: BotInfo | null;
  owner: { id: number; name: string; username: string | null } | null;
  /** The open pairing offer; `candidate` = who sent the code and waits for the owner's confirmation (H3). */
  pair: { link: string; expiresAt: string; candidate: { userId: number; name: string; username: string | null } | null } | null;
  lastPollAt: string | null;
  /** Another getUpdates client (or a webhook) holds the bot. */
  conflict: boolean;
  afk: boolean;
  testAt: string | null;
  /** Manager that receives owner messages: the pinned one (setting `telegram.managerId`) and the one in use now. */
  target: { pinned: string | null; resolved: string | null };
}

type Empty = Record<string, never>;
/** The per-boot dashboard key (`dashboard.key`, read by the dashboard server only): proof a call comes from the dashboard (H3). */
type Keyed = { key?: string };

/**
 * Telegram host verbs; `HostVerbs` extends this. Owner-only: agents and workers get a policy deny on every one (H3).
 * Errors: 400 bad token, 403 a dashboard-only verb without the dashboard key, 404 no candidate or no owner, 409 not paired,
 * token missing or the candidate changed, 502 Telegram unreachable.
 */
export interface TelegramVerbs {
  /** Without the dashboard key `pair` is null (the pairing link is the dashboard's alone). */
  "telegram.status": { args: Keyed; result: TelegramStatus };
  /** Validates with getMe and stores it; never echoes the token. 403 without the dashboard key. */
  "telegram.token.set": { args: Keyed & { token: string }; result: { bot: BotInfo } };
  /** 403 without the dashboard key. */
  "telegram.token.remove": { args: Keyed; result: { removed: boolean } };
  /** Opens a new pairing offer. 403 without the dashboard key. */
  "telegram.pair": { args: Keyed; result: TelegramStatus };
  /** The owner confirms the candidate the dashboard showed (`userId`); 409 when the candidate changed meanwhile, 403 without the key. */
  "telegram.pair.confirm": { args: Keyed & { userId: number }; result: TelegramStatus };
  /** 403 without the dashboard key. */
  "telegram.unpair": { args: Keyed; result: TelegramStatus };
  /** 403 without the dashboard key. */
  "telegram.test": { args: Keyed; result: { messageId: number } };
  /** 403 without the dashboard key. */
  "telegram.afk": { args: Keyed & { on: boolean }; result: TelegramStatus };
}

/** Every Telegram verb, for `HOST_VERBS`. */
export const TELEGRAM_VERBS = [
  "telegram.status", "telegram.token.set", "telegram.token.remove", "telegram.pair", "telegram.pair.confirm", "telegram.unpair", "telegram.test", "telegram.afk",
] as const satisfies readonly (keyof TelegramVerbs)[];
