import { randomUUID } from "node:crypto";
import { CliError } from "../cli.error.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import { keyMatches, writeDashboardKey } from "./telegram.dashkey.ts";
import type { TelegramServices } from "./telegram.host.ts";
import type { OutItem, TelegramSettings, TgApi, TgMessage } from "./telegram.types.ts";
import type { TelegramStatus, TelegramVerbs } from "./telegram.verbs.types.ts";

// The `telegram.*` host verbs. Pairing, unpairing and token changes are dashboard-only (H3): they need this boot's
// dashboard key, which only the dashboard server can read, so an agent reaching the socket cannot pair or swap the token.

/** Socket status of a dashboard-only verb called without the dashboard key. */
const DASHBOARD_ONLY_STATUS = 403;
const TEST_TEXT = "claude-manager: test message. Telegram works.";
const PAIRED_TEXT = "claude-manager: paired. Messages you send here go to your manager chat; /help lists the commands.";

/** This boot's dashboard key: `given` (tests) or a fresh one in `dashboard.key`; when that write fails, one nobody holds. */
export function bootDashboardKey(log: (line: string) => void, given?: string): string {
  if (given) return given;
  try {
    return writeDashboardKey();
  } catch (err) {
    // Without a key file no caller passes `requireKey`: the dashboard-only verbs answer 403 until the next boot.
    log(`telegram: writing the dashboard key failed; pairing and token changes are refused: ${err instanceof Error ? err.message : String(err)}`);
    return randomUUID();
  }
}

/** What the verbs use of the running channel. */
export interface VerbContext {
  svc: TelegramServices;
  dashKey: string;
  settings: () => TelegramSettings;
  target: () => string | null;
  afk: () => boolean;
  api: () => TgApi | null;
  /** (Re)starts the loops on the stored token. */
  useToken: () => Promise<void>;
  push: (item: OutItem) => boolean;
  now: () => number;
}

/** The `telegram.*` handlers. */
export function telegramVerbs(c: VerbContext): HostHandlers {
  const { svc, dashKey, settings, target, afk, useToken, push, now } = c;
  /** Dashboard-only verbs (H3): 403 unless the caller holds this boot's dashboard key; the key is never echoed. */
  const requireKey = (a: { key?: unknown } | undefined) => {
    if (!keyMatches(dashKey, a?.key)) throw new CliError("only the dashboard can do this (Settings > Telegram)", DASHBOARD_ONLY_STATUS, "invalid", "dashboard-only");
  };
  const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
  /** `withPair`: the pairing link and candidate are shown to the dashboard only. */
  const status = (withPair: boolean): TelegramStatus => {
    const s = svc;
    const botId = Number(s.store.get("botId"));
    const o = s.pairing.owner(), offer = s.pairing.offer(), c = s.pairing.candidate();
    return {
      tokenState: s.token.state(),
      bot: botId ? { id: botId, username: s.store.get("botUsername") ?? "", name: s.store.get("botName") ?? "" } : null,
      owner: o ? { id: o.userId, name: o.name, username: o.username } : null,
      pair: offer && withPair ? { link: offer.link, expiresAt: iso(offer.expiresAt)!, candidate: c ? { userId: c.userId, name: c.name, username: c.username } : null } : null,
      lastPollAt: iso(s.poller.lastPollAt()), conflict: s.poller.conflict(), afk: afk(), testAt: s.store.get("testAt"),
      target: { pinned: settings().managerId, resolved: target() },
    };
  };
  const verbs: { [V in keyof TelegramVerbs]: HostHandler<V> } = {
    "telegram.status": (a) => status(keyMatches(dashKey, a?.key)),
    "telegram.token.set": async (a) => {
      requireKey(a);
      const bot = await svc.token.set(String(a?.token ?? ""));
      await useToken();
      return { bot };
    },
    "telegram.token.remove": async (a) => {
      requireKey(a);
      const removed = await svc.token.remove();
      await useToken();
      return { removed };
    },
    "telegram.pair": (a) => {
      requireKey(a);
      const bot = svc.store.get("botUsername");
      if (!bot) throw new CliError("set the bot token first", 1, "conflict");
      svc.pairing.open(bot);
      return status(true);
    },
    "telegram.pair.confirm": (a) => {
      requireKey(a);
      if (typeof a?.userId !== "number") throw new CliError("userId: the candidate the dashboard showed is required");
      const c = svc.pairing.candidate();
      if (!c) throw new CliError("nobody has sent the pairing code yet", 1, "not_found");
      if (c.userId !== a.userId) throw new CliError("the pairing request changed; check who it is and confirm again", 1, "conflict", "candidate-changed");
      svc.pairing.confirm();
      push({ kind: "other", text: PAIRED_TEXT, urgent: true });
      return status(true);
    },
    "telegram.unpair": (a) => (requireKey(a), svc.pairing.unpair(), status(true)),
    "telegram.test": async () => {
      const o = svc.pairing.owner();
      const api = c.api();
      if (!api || !o) throw new CliError(api ? "not paired yet" : "no usable bot token", 1, "conflict");
      const m = await api.call<TgMessage>("sendMessage", { chat_id: o.chatId, text: TEST_TEXT });
      svc.store.set("testAt", new Date(now()).toISOString());
      return { messageId: m.message_id };
    },
    "telegram.afk": (a) => {
      if (typeof a?.on !== "boolean") throw new CliError("on must be true or false");
      svc.store.set("afk", a.on ? "1" : "0");
      return status(keyMatches(dashKey, (a as { key?: unknown }).key));
    },
  };
  return verbs as HostHandlers;
}
