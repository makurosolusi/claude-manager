import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { Card } from "../board/board.types.ts";
import { readableVaultValues } from "../feedback/feedback.vault.ts";
import { recordHostOrder } from "../host/host.orders.ts";
import type { HandlerContext, HostHandler, HostHandlers } from "../host/host.socket.ts";
import type { HostArgs, HostEvent, HostVerb, ManagerRecord } from "../host/host.types.ts";
import type { TurnFrom } from "../host/manager.delivery.ts";
import { createCallbacks } from "./telegram.callbacks.ts";
import { createTgApi } from "./telegram.api.ts";
import { inQuietHours, telegramSettings } from "./telegram.config.ts";
import type { OutboxDeps, PollerDeps, TelegramCallbacks, TelegramOutbox, TelegramPairing, TelegramPoller, TelegramStore, TelegramToken } from "./telegram.contracts.ts";
import { openTelegramDb } from "./telegram.db.ts";
import { createInbound, type TelegramInbound } from "./telegram.inbound.ts";
import { createNotifier } from "./telegram.notify.ts";
import { createOutbox } from "./telegram.outbox.ts";
import { createPairing, type PairingNotify } from "./telegram.pairing.ts";
import { createPoller } from "./telegram.poller.ts";
import { createRelay } from "./telegram.relay.ts";
import { createStore } from "./telegram.store.ts";
import { createTokenService } from "./telegram.token.ts";
import { TELEGRAM_TOKEN_RE, type Clock, type OutItem, type TelegramSettings, type TgApi, type TgMessage } from "./telegram.types.ts";
import { TELEGRAM_VERBS, type TelegramStatus, type TelegramVerbs } from "./telegram.verbs.types.ts";

// The Telegram owner channel inside the host: builds the services over telegram.db, runs the poller and the outbox while a
// token is stored, routes updates (inbound), relays replies, turns host events into notifications and serves the
// `telegram.*` verbs. Sending is host-only: nothing here is reachable by an agent except through those owner-only verbs.

/** How often quiet hours, summaries, the enabled switch and pruning are checked. */
export const TELEGRAM_TICK_MS = 60_000;
/** Shorter vault values are not masked by value: they would blank ordinary words. */
const SECRET_MIN = 6;
const TEST_TEXT = "claude-manager: test message. Telegram works.";
const PAIRED_TEXT = "claude-manager: paired. Messages you send here go to your manager chat; /help lists the commands.";

/** The services one host runs; tests pass their own through `TelegramHostDeps.services`. */
export interface TelegramServices {
  store: TelegramStore;
  pairing: TelegramPairing;
  callbacks: TelegramCallbacks;
  token: TelegramToken;
  outbox: TelegramOutbox;
  poller: TelegramPoller;
}

/** What the host hands the service factory: its callbacks for the outbox, the poller and pairing notices. */
export interface ServiceWiring {
  outbox: Omit<OutboxDeps, "store">;
  poller: Omit<PollerDeps, "store">;
  onSkipped: (n: { stale: number; notPrivate: number }) => void;
  notify: PairingNotify;
  apiFor: (token: string) => TgApi;
  /** The owner's quiet hours are on at `now`: the outbox sends silently. */
  quiet: (now: number) => boolean;
  now: Clock;
  log: (line: string) => void;
}

export interface TelegramHostDeps {
  reg: { list(): ManagerRecord[]; send(id: string, text: string, uuid: string, from?: TurnFrom): Promise<void> };
  /** The host's verb handlers (approvals, interrupt, workers.control, tasks.digest), called like the socket does. */
  handlers: () => HostHandlers;
  /** The dashboard is subscribed to this manager. */
  watching: (managerId: string) => boolean;
  log: (line: string) => void;
  /** A local OS notification (pairing changes, dead token). */
  osNotify: (title: string) => void;
  settings?: () => TelegramSettings;
  now?: Clock;
  /** test-only: replaces the telegram.db-backed services. */
  services?: (w: ServiceWiring) => TelegramServices;
  /** test-only (H1): the Bot API client for a token; the base URL is never read from config or env. */
  apiFor?: (token: string) => TgApi;
  /** Vault values masked before anything leaves (M9). */
  secrets?: () => Promise<string[]>;
}

export interface TelegramHost {
  handlers: HostHandlers;
  onEvent(e: HostEvent): void;
  onCard(managerId: string, card: Card): void;
  /** Settles once the stored token was read and the loops started. */
  ready: Promise<void>;
  dispose(): void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const TOKEN_G = new RegExp(TELEGRAM_TOKEN_RE.source, "g");
const CTX: HandlerContext = { conn: {}, push: () => undefined, onClose: () => undefined };

function defaultServices(w: ServiceWiring): TelegramServices {
  const db = openTelegramDb();
  const store = createStore({ db, now: w.now });
  const pairing = createPairing({ db, now: w.now, notify: w.notify });
  return {
    store, pairing, callbacks: createCallbacks({ db, now: w.now }),
    token: createTokenService({ store, apiFor: w.apiFor, now: w.now, pairing, notify: w.notify }),
    outbox: createOutbox({ store, ...w.outbox }, { log: w.log, quiet: w.quiet }),
    poller: createPoller({ store, ...w.poller }, { log: w.log, onSkipped: w.onSkipped }),
  };
}

/** The verbs of a host whose Telegram state could not be opened: each answers 500. */
function offHost(why: string): TelegramHost {
  const off = () => { throw new CliError(`Telegram is unavailable on this host: ${why}`, 1, "server"); };
  const handlers = Object.fromEntries(TELEGRAM_VERBS.map((v) => [v, off])) as HostHandlers;
  return { handlers, onEvent: () => undefined, onCard: () => undefined, ready: Promise.resolve(), dispose: () => undefined };
}

/** Starts the Telegram channel; a failure to open its state leaves the host running with every verb answering 500. */
export function startTelegram(d: TelegramHostDeps): TelegramHost {
  const now = d.now ?? Date.now;
  const settings = d.settings ?? (() => telegramSettings(loadConfigSync()));
  const apiFor = d.apiFor ?? ((token: string) => createTgApi(token));
  let api: TgApi | null = null;
  let secrets: string[] = [];
  let looping = false;
  let inbound: TelegramInbound | undefined;

  const redact = (text: string): string => {
    let out = maskText(text, { prose: true }).text.replace(TOKEN_G, "***");
    for (const s of secrets) if (s.length >= SECRET_MIN) out = out.split(s).join("***");
    return out;
  };
  let svc: TelegramServices;
  const owner = () => svc.pairing.owner();
  const push = (item: OutItem) => svc.outbox.push(item);
  const wiring: ServiceWiring = {
    now, log: d.log, apiFor, quiet: (t) => inQuietHours(settings(), new Date(t)),
    notify: { chat: (chatId, text) => (api ? api.call("sendMessage", { chat_id: chatId, text: redact(text) }) : Promise.reject(new Error("no usable bot token"))), os: (title, body) => d.osNotify(`${title}: ${body}`) },
    onSkipped: ({ stale }) => void (stale && push({ kind: "other", urgent: true, text: `${stale} message(s) older than 10 minutes were skipped. Send them again if they still matter.` })),
    outbox: {
      api: () => api, chatId: () => owner()?.chatId ?? null, redact, now,
      onSent: (item, ids) => {
        const nonces = (item.buttons ?? []).flat().map((b) => b.callback_data);
        const o = owner();
        if (nonces.length && o && ids.length) svc.callbacks.bind(nonces, o.chatId, ids[ids.length - 1]!);
      },
    },
    poller: {
      api: () => api, now, onUpdate: (u) => inbound?.onUpdate(u),
      onDead: () => {
        svc.token.markDead();
        d.osNotify("Telegram: the bot token was revoked; set a new one in Settings");
      },
      onConflict: (on) => void (on && d.osNotify("Telegram: another program polls this bot; only one machine may use it")),
    },
  };
  try {
    svc = (d.services ?? defaultServices)(wiring);
  } catch (err) {
    d.log(`telegram: the owner channel is off, the host runs without it: ${msg(err)}`);
    return offHost(msg(err));
  }

  const nameOf = (id: string) => {
    const m = d.reg.list().find((r) => r.id === id);
    return m?.name || (m ? m.cwd.split("/").filter(Boolean).pop() ?? id.slice(0, 8) : id.slice(0, 8));
  };
  /** "Messages go to": the pinned manager when it exists, else the most recently active chat manager that is not a job run. */
  const target = (): string | null => {
    const all = d.reg.list();
    const pinned = settings().managerId;
    if (pinned && all.some((m) => m.id === pinned)) return pinned;
    const at = (m: ManagerRecord) => Date.parse(m.lastEventAt ?? m.createdAt) || 0;
    return all.filter((m) => m.mode === "chat" && !m.unattended).sort((a, b) => at(b) - at(a))[0]?.id ?? null;
  };
  const call = async <V extends HostVerb>(verb: V, args: HostArgs<V>) => {
    const h = d.handlers()[verb] as HostHandler<V> | undefined;
    if (!h) throw new CliError(`${verb} is not served by this host`, 1, "server");
    return await h(args, CTX);
  };
  const afk = () => svc.store.get("afk") === "1";
  const relay = createRelay({ push: (i) => void push(i), nameOf });
  const notifier = createNotifier({
    push, issue: (a, t, ttl) => svc.callbacks.issue(a, t, ttl), settings, afk, watching: d.watching, nameOf, now,
    inQuiet: (t) => inQuietHours(settings(), new Date(t)),
  });
  inbound = createInbound({
    pairing: svc.pairing, callbacks: svc.callbacks, api: () => api, push: (i) => void push(i), target, managers: () => d.reg.list(), nameOf,
    sessionOf: (id) => d.reg.list().find((m) => m.id === id)?.sessionId ?? id,
    deliver: (id, text, uuid) => d.reg.send(id, text, uuid, "app"), call,
    recordOrder: (session, text, by) => recordHostOrder(session, text, by, d.log),
    track: (id, uuid) => relay.track(id, uuid), setAfk: (on) => svc.store.set("afk", on ? "1" : "0"),
    onCandidate: (c) => d.osNotify(`Telegram: ${c.name} sent the pairing code; confirm it in Settings`), now, log: d.log,
  });

  async function stopLoops(): Promise<void> {
    if (!looping) return;
    looping = false;
    await Promise.all([svc.poller.stop(), svc.outbox.stop()]);
  }
  /** (Re)starts the loops on the stored token; nothing runs without one or while the channel is switched off. */
  async function useToken(): Promise<void> {
    await stopLoops();
    const token = await svc.token.read();
    api = token ? apiFor(token) : null;
    if (!api || !settings().enabled) return;
    secrets = await (d.secrets ?? readableVaultValues)().catch((err: unknown) => (d.log(`telegram: vault values unreadable, masking patterns only: ${msg(err)}`), []));
    svc.poller.start();
    svc.outbox.start();
    looping = true;
  }
  const ready = useToken().catch((err: unknown) => d.log(`telegram: start failed: ${msg(err)}`));

  const summary = (): string => {
    const ms = d.reg.list().filter((m) => m.mode === "chat" && !m.unattended);
    const by = (s: string) => ms.filter((m) => m.status === s).map((m) => nameOf(m.id));
    return [`Progress summary: ${ms.length} manager chat(s)`, `Working: ${by("working").join(", ") || "none"}`, `Waiting on you: ${by("needs_you").join(", ") || "none"}`].join("\n");
  };
  const timer = setInterval(() => {
    const on = settings().enabled;
    if (on !== looping && api) void (on ? useToken() : stopLoops()).catch((err: unknown) => d.log(`telegram: switching ${on ? "on" : "off"} failed: ${msg(err)}`));
    notifier.tick(summary);
    svc.store.prune(now());
  }, TELEGRAM_TICK_MS);
  timer.unref?.(); // never what keeps the host (or a test) alive

  const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
  const status = (): TelegramStatus => {
    const s = svc;
    const botId = Number(s.store.get("botId"));
    const o = s.pairing.owner(), offer = s.pairing.offer(), c = s.pairing.candidate();
    return {
      tokenState: s.token.state(),
      bot: botId ? { id: botId, username: s.store.get("botUsername") ?? "", name: s.store.get("botName") ?? "" } : null,
      owner: o ? { id: o.userId, name: o.name, username: o.username } : null,
      pair: offer ? { link: offer.link, expiresAt: iso(offer.expiresAt)!, candidate: c ? { name: c.name, username: c.username } : null } : null,
      lastPollAt: iso(s.poller.lastPollAt()), conflict: s.poller.conflict(), afk: afk(), testAt: s.store.get("testAt"),
      target: { pinned: settings().managerId, resolved: target() },
    };
  };
  const verbs: { [V in keyof TelegramVerbs]: HostHandler<V> } = {
    "telegram.status": () => status(),
    "telegram.token.set": async (a) => {
      const bot = await svc.token.set(String(a?.token ?? ""));
      await useToken();
      return { bot };
    },
    "telegram.token.remove": async () => {
      const removed = await svc.token.remove();
      await useToken();
      return { removed };
    },
    "telegram.pair": () => {
      const bot = svc.store.get("botUsername");
      if (!bot) throw new CliError("set the bot token first", 1, "conflict");
      svc.pairing.open(bot);
      return status();
    },
    "telegram.pair.confirm": () => {
      if (!svc.pairing.candidate()) throw new CliError("nobody has sent the pairing code yet", 1, "not_found");
      svc.pairing.confirm();
      push({ kind: "other", text: PAIRED_TEXT, urgent: true });
      return status();
    },
    "telegram.unpair": () => (svc.pairing.unpair(), status()),
    "telegram.test": async () => {
      const o = svc.pairing.owner();
      if (!api || !o) throw new CliError(api ? "not paired yet" : "no usable bot token", 1, "conflict");
      const m = await api.call<TgMessage>("sendMessage", { chat_id: o.chatId, text: TEST_TEXT });
      svc.store.set("testAt", new Date(now()).toISOString());
      return { messageId: m.message_id };
    },
    "telegram.afk": (a) => {
      if (typeof a?.on !== "boolean") throw new CliError("on must be true or false");
      svc.store.set("afk", a.on ? "1" : "0");
      return status();
    },
  };

  return {
    handlers: verbs as HostHandlers,
    onEvent(e) {
      try {
        relay.onEvent(e);
        notifier.onEvent(e);
      } catch (err) {
        d.log(`telegram: handling a ${e.type} event failed: ${msg(err)}`);
      }
    },
    onCard(managerId, card) {
      try {
        notifier.onCard(managerId, card);
      } catch (err) {
        d.log(`telegram: the closing card of ${managerId} was not sent: ${msg(err)}`);
      }
    },
    ready,
    dispose() {
      clearInterval(timer);
      relay.dispose();
      void stopLoops().catch((err: unknown) => d.log(`telegram: stopping failed: ${msg(err)}`));
    },
  };
}
