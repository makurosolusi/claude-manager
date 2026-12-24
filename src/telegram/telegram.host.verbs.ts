import { CliError } from "../cli.error.ts";
import type { SecretStoreStatus } from "../secrets/secrets.backend.ts";
import type { HostHandler, HostHandlers } from "../host/host.socket.ts";
import { closeAppsAllowed } from "./telegram.apps.ts";
import { keyMatches, requireDashboardKey } from "./telegram.dashkey.ts";
import type { TelegramServices } from "./telegram.host.ts";
import type { NodeLinks } from "./telegram.nodes.link.ts";
import type { OutItem, TelegramSettings, TgApi, TgMessage } from "./telegram.types.ts";
import { warnOwner as warn } from "./telegram.verbs.notice.ts";
import { cleanToken } from "./telegram.token.ts";
import type { NodeLinkResult, TelegramOwnerVerbs, TelegramStatus } from "./telegram.verbs.types.ts";

// The owner's `telegram.*` host verbs. Pairing, unpairing and token changes are dashboard-only (H3): they need this boot's
// dashboard key, which only the dashboard server can read, so an agent reaching the socket cannot pair or swap the token.

const TEST_TEXT = "claude-manager: test message. Telegram works.";
const PAIRED_TEXT = "claude-manager: paired. Messages you send here go to your manager chat; /help lists the commands.";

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
  log: (line: string) => void;
  /** test-only: replaces CHANGE_NOTICE_MS. */
  noticeMs?: number;
  /** The remotes holding the send-only link: an unpair or a token change takes every link back. */
  remotes?: Pick<NodeLinks, "linked" | "unlinkAll">;
  /** Where secrets are saved now and why; `telegram.status` carries it when given. */
  secretStore?: () => Promise<SecretStoreStatus>;
}

type Row = NodeLinkResult["results"][number];

/** The paste is the stored token (a re-save): the remotes keep their link. A paste that is no token is a change (it fails anyway). */
function sameToken(raw: string, stored: string | null): boolean {
  if (stored === null) return false;
  try {
    return cleanToken(raw) === stored;
  } catch (err) {
    if (err instanceof CliError) return false;
    throw err;
  }
}

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

/** The `nodeLinks` state as status rows; `current` = linked with this bot and this owner's chat. Unreadable state reads as none. */
function remoteLinks(c: VerbContext, botId: number): TelegramStatus["remoteLinks"] {
  const raw = c.svc.store.get("nodeLinks");
  if (!raw) return [];
  let links: unknown;
  try {
    links = JSON.parse(raw);
  } catch (err) {
    c.log(`telegram: the remote link list is unreadable, shown as empty: ${(err as Error).message}`);
    return [];
  }
  if (!links || typeof links !== "object" || Array.isArray(links)) return [];
  const chatId = c.svc.pairing.owner()?.chatId;
  return Object.entries(links as Record<string, { at?: unknown; fp?: unknown }>).flatMap(([node, l]) =>
    typeof l?.at === "number" && Number.isFinite(l.at) ? [{ node, linkedAt: new Date(l.at).toISOString(), current: chatId !== undefined && l.fp === `${botId}:${chatId}` }] : []);
}

/** `withPair`: the pairing link and candidate are shown to the dashboard only. */
function statusOf(c: VerbContext, withPair: boolean): TelegramStatus {
  const s = c.svc;
  const botId = Number(s.store.get("botId"));
  const o = s.pairing.owner(), offer = s.pairing.offer(), cand = s.pairing.candidate();
  return {
    tokenState: s.token.state(),
    bot: botId ? { id: botId, username: s.store.get("botUsername") ?? "", name: s.store.get("botName") ?? "" } : null,
    owner: o ? { id: o.userId, name: o.name, username: o.username } : null,
    pair: offer && withPair ? { link: offer.link, expiresAt: iso(offer.expiresAt)!, candidate: cand ? { userId: cand.userId, name: cand.name, username: cand.username } : null } : null,
    lastPollAt: iso(s.poller.lastPollAt()), conflict: s.poller.conflict(), afk: c.afk(), testAt: s.store.get("testAt"),
    target: { pinned: c.settings().managerId, resolved: c.target() },
    remoteLinks: remoteLinks(c, botId),
    closeApps: closeAppsAllowed(s.store.get("closeApps")),
  };
}

/** The owner's `telegram.*` handlers. */
export function telegramVerbs(c: VerbContext): HostHandlers {
  const { svc, dashKey, useToken, push, now } = c;
  const requireKey = (a: { key?: unknown } | undefined) => requireDashboardKey(dashKey, a);
  /** `remotes`: the linked remotes this change unlinks, named in the warning. */
  const warnOwner = (remotes: string[] = []) => warn({ owner: () => svc.pairing.owner(), api: c.api, now, log: c.log, ms: c.noticeMs, remotes });
  const linked = () => c.remotes?.linked() ?? [];
  /** Unlinks every remote after an unpair or a token change, best effort; an unexpected failure is reported per remote. */
  async function takeBack(): Promise<{ remotes?: Row[] }> {
    if (!c.remotes || !linked().length) return {};
    try {
      return { remotes: await c.remotes.unlinkAll() };
    } catch (err) {
      const reason = `unlinking failed: ${err instanceof Error ? err.message : String(err)}`;
      c.log(`telegram: ${reason}`);
      return { remotes: linked().map((node) => ({ node, ok: false, reason })) };
    }
  }
  const status = (withPair: boolean) => statusOf(c, withPair);
  const verbs: { [V in keyof TelegramOwnerVerbs]: HostHandler<V> } = {
    "telegram.status": async (a) => ({ ...status(keyMatches(dashKey, a?.key)), ...(c.secretStore ? { secretStore: await c.secretStore() } : {}) }),
    "telegram.token.set": async (a) => {
      requireKey(a);
      const raw = String(a?.token ?? "");
      const changes = !sameToken(raw, await svc.token.read());
      await warnOwner(changes ? linked() : []);
      const bot = await svc.token.set(raw);
      await useToken();
      return { bot, ...(changes ? await takeBack() : {}) };
    },
    "telegram.token.remove": async (a) => {
      requireKey(a);
      await warnOwner(linked());
      const removed = await svc.token.remove();
      await useToken();
      return { removed, ...(await takeBack()) };
    },
    "telegram.pair": async (a) => {
      requireKey(a);
      const bot = svc.store.get("botUsername");
      if (!bot) throw new CliError("set the bot token first", 1, "conflict");
      await warnOwner();
      svc.pairing.open(bot);
      return status(true);
    },
    "telegram.pair.confirm": async (a) => {
      requireKey(a);
      if (typeof a?.userId !== "number") throw new CliError("userId: the candidate the dashboard showed is required");
      const cand = svc.pairing.candidate();
      if (!cand) throw new CliError("nobody has sent the pairing code yet", 1, "not_found");
      if (cand.userId !== a.userId) throw new CliError("the pairing request changed; check who it is and confirm again", 1, "conflict", "candidate-changed");
      await warnOwner();
      if (svc.pairing.candidate()?.userId !== a.userId) throw new CliError("the pairing request changed; check who it is and confirm again", 1, "conflict", "candidate-changed");
      svc.pairing.confirm();
      push({ kind: "other", text: PAIRED_TEXT, urgent: true, why: "order" });
      return status(true);
    },
    "telegram.unpair": async (a) => {
      requireKey(a);
      await warnOwner(linked());
      svc.pairing.unpair();
      const taken = await takeBack();
      return { ...status(true), ...taken };
    },
    "telegram.test": async (a) => {
      requireKey(a);
      const o = svc.pairing.owner();
      const api = c.api();
      if (!api || !o) throw new CliError(api ? "not paired yet" : "no usable bot token", 1, "conflict");
      const m = await api.call<TgMessage>("sendMessage", { chat_id: o.chatId, text: TEST_TEXT });
      svc.store.set("testAt", new Date(now()).toISOString());
      return { messageId: m.message_id };
    },
    "telegram.closeApps.set": (a) => {
      requireKey(a);
      if (typeof a?.on !== "boolean") throw new CliError("on must be true or false");
      svc.store.set("closeApps", a.on ? "on" : "off");
      return status(true);
    },
    "telegram.afk": (a) => {
      requireKey(a);
      if (typeof a?.on !== "boolean") throw new CliError("on must be true or false");
      svc.store.set("afk", a.on ? "1" : "0");
      return status(true);
    },
  };
  return verbs as HostHandlers;
}
