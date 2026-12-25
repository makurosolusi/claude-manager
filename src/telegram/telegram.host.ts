import { hostname } from "node:os";
import { CliError } from "../cli.error.ts";
import { privacyOn } from "../host/apps.alert.ts";
import { auditQuit } from "../machine/apps.quit.audit.ts";
import { quitApp } from "../machine/apps.quit.ts";
import { resetAppsCache, scanApps } from "../machine/apps.scan.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { closeAppsAllowed, createTelegramApps, type TelegramAppsDeps } from "./telegram.apps.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { Card } from "../board/board.types.ts";
import type { NeedsYouNote } from "../browser/browser.attention.ts";
import type { OutboxItem } from "../nodes/nodes.types.ts";
import { readableVaultValues } from "../feedback/feedback.vault.ts";
import { secretStoreStatus } from "../secrets/secrets.backend.ts";
import { within } from "../host/chat.lines.ts";
import { recordHostOrder } from "../host/host.orders.ts";
import { defaultPeerTarget } from "../host/peer.inject.ts";
import type { HandlerContext, HostHandler, HostHandlers } from "../host/host.socket.ts";
import type { HostArgs, HostEvent, HostVerb, ManagerRecord } from "../host/host.types.ts";
import type { TurnFrom } from "../host/manager.delivery.ts";
import { createCallbacks } from "./telegram.callbacks.ts";
import { createTgApi } from "./telegram.api.ts";
import { inQuietHours, telegramSettings } from "./telegram.config.ts";
import type { OutboxDeps, PollerDeps, TelegramCallbacks, TelegramOutbox, TelegramPairing, TelegramPoller, TelegramStore, TelegramToken } from "./telegram.contracts.ts";
import { openTelegramDb } from "./telegram.db.ts";
import { bootDashboardKey } from "./telegram.dashkey.ts";
import { telegramVerbs, type VerbContext } from "./telegram.host.verbs.ts";
import { historyVerbs, openHistory, type TelegramHistory } from "./telegram.history.ts";
import { AFK_NOTE, AFK_PHOTO_HINT, createInbound, type InboundDeps, type TelegramInbound } from "./telegram.inbound.ts";
import { nodeLinkVerbs, type NodeLinkContext } from "./telegram.nodes.link.ts";
import { createNotifier, morningKey, type MessageNotice, type MorningGate } from "./telegram.notify.ts";
import { createOutbox } from "./telegram.outbox.ts";
import { createPairing, type PairingNotify } from "./telegram.pairing.ts";
import { createPhotos } from "./telegram.photo.ts";
import { createProfile } from "./telegram.profile.ts";
import { createPoller } from "./telegram.poller.ts";
import { createTextSend } from "./telegram.send.ts";
import { createFastLane } from "./telegram.fastlane.ts";
import { chatRefOf, createFollow } from "./telegram.follow.ts";
export { originOrNull, turnOriginFor } from "./telegram.follow.ts"; // for host.wiring (task origins), keeping it within its size limit
import type { FollowUpItem } from "./telegram.followup.gate.ts";
import { ownerAlert, startMilestones, type PushResult } from "./telegram.milestone.ts";
import { wireNews } from "./telegram.gate.wiring.ts";
import { centralOf } from "../host/central.rules.ts";
import { createPromises } from "./telegram.promises.ts";
import { isQuestionKey, questionKey } from "./telegram.questions.ts";
import { createReminded } from "./telegram.reminded.ts";
import { createRedactor } from "./telegram.redact.ts";
import { configuredLanguage } from "./telegram.lang.ts";
import { createPending, recoverPending } from "./telegram.pending.ts";
import { createRelay } from "./telegram.relay.ts";
import { createStore } from "./telegram.store.ts";
import { createTokenService } from "./telegram.token.ts";
import { voiceTap, type VoiceHost } from "./telegram.voice.ts";
import { createVoiceSend, type VoiceSendDeps } from "./telegram.voice.send.ts";
import { hostTranscriber, listenVoice } from "./telegram.listen.ts";
import { createWatchdog } from "./telegram.watchdog.ts";
import { withBugEvents } from "./telegram.bugevent.ts";
import { APP_SENDER, ROUTER_SENDER, type Clock, type OutItem, type TelegramSettings, type TgApi } from "./telegram.types.ts";
import { TELEGRAM_VERBS } from "./telegram.verbs.types.ts";
import { recordSpoken } from "../voice/voice.spoken.ts";

// The Telegram owner channel inside the host: builds the services over telegram.db, runs the poller and the outbox while a
// token is stored, routes updates (inbound), relays replies, turns host events into notifications and serves the
// `telegram.*` verbs. Sending is host-only: nothing here is reachable by an agent except through those owner-only verbs.

/** How often quiet hours, summaries, the enabled switch and pruning are checked. */
export const TELEGRAM_TICK_MS = 60_000;
/** The longest a host shutdown or restart handoff waits for the poller and outbox to stop before carrying on. */
export const TELEGRAM_STOP_TIMEOUT_MS = 3_000;

/** The services one host runs; tests pass their own through `TelegramHostDeps.services`. */
export interface TelegramServices {
  store: TelegramStore;
  pairing: TelegramPairing;
  callbacks: TelegramCallbacks;
  token: TelegramToken;
  outbox: TelegramOutbox;
  poller: TelegramPoller;
  history?: TelegramHistory; // the conversation for the dashboard (history.db); absent when it could not be opened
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
  reg: { list(): ManagerRecord[]; send(id: string, text: string, uuid: string, from?: TurnFrom, imageIds?: readonly string[], by?: string, o?: { ownerTry?: boolean }): Promise<void> };
  /** The host's verb handlers (approvals, interrupt, workers.control, tasks.digest), called like the socket does. */
  handlers: () => HostHandlers;
  /** The dashboard is subscribed to this manager. */
  watching: (managerId: string) => boolean;
  log: (line: string) => void;
  /** A local OS notification (pairing changes, dead token). */
  osNotify: (title: string) => void;
  /** Owner sleep mode is on (friends' message notices wait for the digest). Default: never. */
  sleeping?: () => boolean;
  settings?: () => TelegramSettings;
  /** Registered project folders a screenshot may come from (with the default folders). */
  projects?: () => string[];
  now?: Clock;
  /** test-only: replaces the telegram.db-backed services. */
  services?: (w: ServiceWiring) => TelegramServices;
  /** test-only (H1): the Bot API client for a token; the base URL is never read from config or env. */
  apiFor?: (token: string) => TgApi;
  /** Vault values masked before anything leaves (M9). */
  secrets?: () => Promise<string[]>;
  /** Where secrets are saved now, shown in Settings › Telegram. Default: the real check, unless `services` is faked (tests). */
  secretStore?: VerbContext["secretStore"];
  /** This boot's dashboard key, made by the host; without it a fresh one is written to `dashboard.key`. */
  dashboardKey?: string;
  /** test-only: the longest wait for the link-change warning; the milestone poll interval (telegram.milestone.ts). */
  changeNoticeMs?: number; milestonePollMs?: number;
  voice?: (item: OutItem) => void; // every item pushed to the owner, text masked, for the manager voice (best effort)
  voiceWords?: InboundDeps["voiceWords"]; // the owner's own words, for voice replies (telegram.inbound.ts)
  makeAudio?: VoiceSendDeps["makeAudio"]; // voice notes to the owner (telegram.voice.send.ts); absent = text only
  /** test-only: fake app scan and quit for `/apps`. */
  apps?: Pick<TelegramAppsDeps, "scan" | "quit" | "platform">;
  /** test-only: fake ssh and remotes for the remote link verbs. */
  nodeLink?: Pick<NodeLinkContext, "ssh" | "nodes" | "laptop">;
}

export interface TelegramHost extends VoiceHost {
  handlers: HostHandlers;
  onEvent(e: HostEvent): void;
  onCard(managerId: string, card: Card): void;
  /** New reports a remote node sent this laptop (nodes.host.ts `onReports`); returns the ids of the handed-over ones filed here. */
  onNodeReports(node: string, items: readonly OutboxItem[]): string[];
  /** This host's Central can bundle a linked node's news for him; null while Telegram is still starting. */
  centralSpeaks(): boolean | null;
  /** An agent's browser needs the owner (host verb `browser.needsYou`). */
  onBrowserNeedsYou(note: NeedsYouNote): void;
  /** A friend's message waits for review (peers.thread.ts `onReviewArrival`). */
  onMessageWaiting(m: MessageNotice): void;
  ownerAlert(title: string, body: string, news?: boolean): ReturnType<typeof ownerAlert>; // host alert to the owner; "node": its report is the alert
  /** This machine's own bot would send that alert and `/apps` there can close an app (the alert then names it). */
  closesApps(): boolean;
  /** A telegram job's text, as written (masked), once per `dedupe`; "off" when the owner channel is not paired here. */
  ownerText(text: string, dedupe: string): PushResult | "off";
  /** A voice note he asked a manager for (`VoiceTelegram.speakNote`); null when sent, else why not. */
  speakNote(text: string): Promise<string | null>;
  /** The morning summary; "off" as well while no chat is paired here. */
  morning: MorningGate;
  /** Whether the message of the filed question `id` reached the paired chat (telegram.store.ts keeps that for 7 days, as long as its buttons work). */
  questionShown(id: number): boolean;
  /** The vault-aware masker the gate uses. */
  redact(text: string): string;
  /** Settles once the stored token was read and the loops started. */
  ready: Promise<void>;
  /** Stops the timer and the loops: the long poll is aborted, a send in flight finishes; resolves once both loops returned. */
  dispose(): Promise<void>;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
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
    history: openHistory({ redact: w.outbox.redact, now: w.now, log: w.log }),
  };
}

/** The verbs of a host whose Telegram state could not be opened: each answers 500. */
function offHost(why: string): TelegramHost {
  const off = () => { throw new CliError(`Telegram is unavailable on this host: ${why}`, 1, "server"); };
  const handlers = Object.fromEntries(TELEGRAM_VERBS.map((v) => [v, off])) as HostHandlers;
  return { handlers, onEvent: () => undefined, onCard: () => undefined, onNodeReports: () => [], centralSpeaks: () => false, onBrowserNeedsYou: () => undefined, onMessageWaiting: () => undefined, ownerAlert: () => "off", closesApps: () => false, ownerText: () => "off", speakNote: async () => `Telegram is unavailable on this host: ${why}`, morning: { state: () => "off", send: () => false }, ownerActiveAt: () => null, questionShown: () => false, redact: createRedactor(() => []), ready: Promise.resolve(), dispose: () => Promise.resolve() };
}

/** Starts the Telegram channel; a failure to open its state leaves the host running with every verb answering 500. */
export function startTelegram(deps: TelegramHostDeps): TelegramHost {
  const d: TelegramHostDeps = { ...deps, log: withBugEvents(deps.log) };
  const now = d.now ?? Date.now;
  const settings = d.settings ?? (() => telegramSettings(loadConfigSync()));
  const apiFor = d.apiFor ?? ((token: string) => createTgApi(token));
  let api: TgApi | null = null;
  let secrets: string[] = [];
  let looping = false;
  let inbound: TelegramInbound | undefined;

  const redact = createRedactor(() => secrets);
  let svc: TelegramServices;
  const owner = () => svc.pairing.owner();
  const tap = voiceTap(d.voice, redact, d.log); let ownerAt: number | null = null;
  const outbox = (item: OutItem) => (tap(item), svc.outbox.push(item));
  const push = (item: OutItem) => gate.push(item); // #508 every road goes through the gate, built below
  const wiring: ServiceWiring = {
    now, log: d.log, apiFor, quiet: (t) => inQuietHours(settings(), new Date(t)),
    notify: { chat: (chatId, text) => (api ? api.call("sendMessage", { chat_id: chatId, text: redact(text) }) : Promise.reject(new Error("no usable bot token"))), os: (title, body) => d.osNotify(`${title}: ${body}`) },
    onSkipped: ({ stale }) => void (stale && push({ kind: "other", managerId: APP_SENDER, urgent: true, why: "answer", text: `${stale} message(s) older than 10 minutes were skipped. Send them again if they still matter.` })),
    outbox: {
      api: () => api, chatId: () => owner()?.chatId ?? null, redact, now,
      stale: async (dedupe) => {
        if (!isQuestionKey(dedupe)) return false;
        for (const m of d.reg.list()) if ((await openQuestions(m.id)).some((q) => questionKey(q.id) === dedupe)) return false;
        return true;
      },
      onSent: (item, ids) => {
        const nonces = (item.buttons ?? []).flat().map((b) => b.callback_data);
        const o = owner();
        if (nonces.length && o && ids.length) svc.callbacks.bind(nonces, o.chatId, ids[ids.length - 1]!);
        svc.history?.sent(item, ids);
        voiceSend.sent(item, ids);
      },
      onDropped: (row) => (svc.history?.dropped(row), gate.giveUp(row.dedupe, "failed")),
      onSettled: (row) => gate.giveUp(row.dedupe, "settled"),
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
  const dashKey = bootDashboardKey(d.log, d.dashboardKey);

  const nameOf = (id: string) => {
    const m = d.reg.list().find((r) => r.id === id);
    return m?.name || (m ? m.cwd.split("/").filter(Boolean).pop() ?? id.slice(0, 8) : id.slice(0, 8));
  };
  /** "Messages go to": the pinned manager when it exists, else Central, else the most recently active chat manager that is not a job run. */
  const target = (): string | null => {
    const all = d.reg.list();
    const pinned = settings().managerId;
    return pinned && all.some((m) => m.id === pinned) ? pinned : defaultPeerTarget(all);
  };
  const call = async <V extends HostVerb>(verb: V, args: HostArgs<V>) => {
    const h = d.handlers()[verb] as HostHandler<V> | undefined;
    if (!h) throw new CliError(`${verb} is not served by this host`, 1, "server");
    return await h(args, CTX);
  };
  const openQuestions = async (managerId: string) => (await call("questions.list", { managerId })).items;
  const afk = () => svc.store.get("afk") === "1";
  const chatRef = () => { const o = owner(); return o ? chatRefOf(o.chatId) : null; };
  const follow = createFollow({ now, redact, chatRef, log: d.log });
  const sendable = () => looping && !!owner();
  const gate = wireNews({ push: outbox, sent: (k) => svc.store.sent(k) !== null, managers: () => d.reg.list(), follow, redact, linked: sendable, quiet: () => inQuietHours(settings(), new Date(now())) || !!d.sleeping?.(), nameOf, lang: () => relay.lang(), now, log: d.log });
  const pending = createPending(svc.store, d.log);
  const voiceSend = createVoiceSend({ makeAudio: d.makeAudio, api: () => api, chatId: () => owner()?.chatId ?? null, callbacks: svc.callbacks, push: (i) => void push(i), redact, secrets: d.secrets ?? readableVaultValues, quiet: wiring.quiet, language: () => configuredLanguage(d.log), record: (m) => void svc.history?.media({ ...m, managerId: ROUTER_SENDER }), now, log: d.log }); // a voice copy of a text already listed
  const relay = createRelay({
    voice: voiceSend.answer,
    push: (i) => void push(i), nameOf, chatId: () => owner()?.chatId ?? null, follow, followUp: (id, text, s) => notifier.followUp({ managerId: id, text, ...s, window: true }),
    language: () => configuredLanguage(d.log), now, log: d.log, persist: pending, resend: (id, text, uuid) => d.reg.send(id, text, uuid, "app", [], "owner", { ownerTry: true }),
  });
  const watchdog = createWatchdog({ pending: () => relay.pending(), push: (i) => void push(i), nameOf, lang: () => relay.lang(), doing: (id) => relay.doing(id), managers: () => d.reg.list(), now, log: d.log });
  const promises = createPromises({ call, push: (i) => void push(i), followUp: (id, text, dedupe, keys) => notifier.followUp({ managerId: id, text, dedupe, keys }), follow,
    reminded: createReminded(d.log), remindAll: () => settings().reminders, chatRef, now });
  const followState = { chatRef, load: () => svc.store.get("followUps"), save: (j: string) => svc.store.set("followUps", j), active: (id: string) => follow.active(id), onSent: (i: FollowUpItem) => void (i.keys?.length && follow.sent(i.managerId, i.keys, i.exchange)) };
  const notifier = createNotifier({
    push, keeps: gate.keeps, hasCentral: () => !!centralOf(d.reg.list()), file: (i) => centralSpeaks() === true && gate.file(i), listen: (text) => voiceSend.answer(text, false), issue: (a, t, ttl) => svc.callbacks.issue(a, t, ttl), settings, afk, watching: d.watching, nameOf, now, unroutable: (id) => !svc.history || !!d.reg.list().find((m) => m.id === id)?.unattended,
    inQuiet: (t) => inQuietHours(settings(), new Date(t)), sleeping: d.sleeping, target, redact, followState, log: d.log,
    openQuestions,
  });
  const fastLane = createFastLane({ target, call, nameOf, doing: (id) => relay.doing(id), queued: () => relay.pending().length, now, log: d.log });
  const photos = createPhotos({
    settings, projects: d.projects, owner, api: () => api, redact, push, route: gate.route, issue: (a, t, ttl) => svc.callbacks.issue(a, t, ttl), managers: () => d.reg.list(), nameOf, quiet: wiring.quiet, now, log: d.log,
    record: (m) => void svc.history?.media(m),
  });
  const afkNote = () => (afk() ? `${AFK_NOTE}${settings().screenshots === "off" ? "" : AFK_PHOTO_HINT}` : null);
  const hear = hostTranscriber(d.log);
  const profile = createProfile({ push, issue: (a, t, ttl) => svc.callbacks.issue(a, t, ttl), ready: () => looping && !!owner(), now, log: d.log });
  const closeAppsOn = () => closeAppsAllowed(svc.store.get("closeApps"));
  // The real quit audits the attempt and its outcome itself; `audit` covers what is refused before it.
  const apps = createTelegramApps({
    enabled: closeAppsOn, ownerUserId: () => owner()?.userId ?? null, scan: () => scanApps(), resetScan: resetAppsCache, quit: (target, who) => quitApp(target, { who }),
    audit: (who, mode, bundleId, pid, outcome) => { const warn = auditQuit(who, mode, bundleId, pid, outcome); if (warn) d.log(`telegram: ${warn}`); },
    privacy: privacyOn, platform: process.platform, machine: () => readRole()?.nodeName ?? hostname().replace(/\.local$/, ""), ...d.apps,
    callbacks: svc.callbacks, api: () => api, push: (i) => void push({ ...i, managerId: ROUTER_SENDER }), log: d.log,
  });
  inbound = createInbound({
    apps, profile, history: svc.history, pairing: svc.pairing, callbacks: svc.callbacks, api: () => api, push: (i) => void push(i), target, managers: () => d.reg.list(), nameOf,
    sessionOf: (id) => d.reg.list().find((m) => m.id === id)?.sessionId ?? id,
    // The paired owner's words: an "app" turn for policy, but a spawn may try an exhausted connection (ownerTry).
    deliver: (id, text, uuid) => d.reg.send(id, text, uuid, "app", [], "owner", { ownerTry: true }), call,
    recordOrder: (session, text, by) => recordHostOrder(session, text, by, d.log),
    voice: voiceSend, track: (id, uuid, text, spoken) => (relay.track(id, uuid, text, undefined, spoken), follow.start(id, text)), statusNote: (id) => promises.statusNote(id), more: () => relay.more(), fastLane: fastLane.answer, voiceWords: d.voiceWords, setAfk: (on) => svc.store.set("afk", on ? "1" : "0"),
    onCandidate: (c) => d.osNotify(`Telegram: ${c.name} sent the pairing code; confirm it in Settings`), redact, now, log: d.log,
    photoAnswer: (g, by) => photos.answer(g, by), afkNote, record: (m) => (ownerAt = now(), svc.history?.received(m)),
    listen: (m) => listenVoice(m, { api: () => api, transcribe: hear, log: d.log }), spoken: (id, text) => recordSpoken(id, text, d.log),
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
  let started = false;
  /** A revoked token leaves the loops running, yet nothing reaches him: no Central speaks then. */
  const centralSpeaks = (): boolean | null => (started ? sendable() && svc.token.state() !== "dead" && !!centralOf(d.reg.list()) : null);
  const ready = useToken().catch((err: unknown) => d.log(`telegram: start failed: ${msg(err)}`)).finally(() => void (started = true));
  void ready.then(() => recoverPending({ pending, relay, managers: () => d.reg.list(), now, log: d.log })).catch((err: unknown) => d.log(`telegram: pending replies not recovered: ${msg(err)}`));
  /** Filed questions still open that never went out: one held in quiet hours or sleep lived only in the memory of the host before. */
  const sendMissedQuestions = async (): Promise<void> => {
    if (!looping || !owner()) return;
    for (const m of d.reg.list()) {
      for (const question of await openQuestions(m.id)) if (!svc.store.sent(questionKey(question.id))) notifier.onEvent({ type: "question", managerId: m.id, question });
    }
  };
  void ready.then(sendMissedQuestions).catch((err: unknown) => d.log(`telegram: open questions not sent again: ${msg(err)}`));

  const summary = (): string => {
    const ms = d.reg.list().filter((m) => m.mode === "chat" && !m.unattended);
    const by = (s: string) => ms.filter((m) => m.status === s).map((m) => nameOf(m.id));
    return [`Progress summary: ${ms.length} manager chat(s)`, `Working: ${by("working").join(", ") || "none"}`, `Waiting on you: ${by("needs_you").join(", ") || "none"}`].join("\n");
  };
  const timer = setInterval(() => {
    const on = settings().enabled;
    if (on !== looping && api) void (on ? useToken() : stopLoops()).catch((err: unknown) => d.log(`telegram: switching ${on ? "on" : "off"} failed: ${msg(err)}`));
    notifier.tick(summary);
    watchdog.tick();
    profile.announce();
    gate.tick();
    void promises.tick().catch((err: unknown) => d.log(`telegram: promised reminders and tasks not checked: ${msg(err)}`));
    svc.store.prune(now());
    svc.history?.prune(now());
  }, TELEGRAM_TICK_MS);
  timer.unref?.(); // never what keeps the host (or a test) alive
  const channel = { sendable, push: gate.queue, now };
  const milestones = startMilestones({ ...channel, hasCentral: () => !!centralOf(d.reg.list()) || gate.relays(), log: d.log, pollMs: d.milestonePollMs });
  const links = nodeLinkVerbs({ svc, dashKey, now, log: d.log, ...d.nodeLink });
  const verbs = telegramVerbs({ svc, dashKey, settings, target, afk, api: () => api, useToken, push, now, log: d.log, noticeMs: d.changeNoticeMs, remotes: links, secretStore: d.secretStore ?? (d.services ? undefined : () => secretStoreStatus()) });
  return {
    handlers: { ...verbs, ...photos.handlers, ...createTextSend({ ...channel, push: gate.text, keeps: (managerId) => gate.keeps({ kind: "done", text: "", urgent: true, managerId }), redact, log: d.log, managers: () => d.reg.list(), state: { load: () => svc.store.get("textSends"), save: (v) => svc.store.set("textSends", v) } }).handlers, ...links.handlers, ...historyVerbs({ svc, dashKey, push }) },
    ownerAlert: (title, body, news) => ownerAlert({ ...channel, log: d.log }, title, body, news),
    closesApps: () => channel.sendable() && !readRole() && closeAppsOn(),
    ownerText: (text, dedupe) => (channel.sendable() ? channel.push(redact(text), dedupe, APP_SENDER, "order") : "off"),
    speakNote: async (text) => (channel.sendable() ? voiceSend.speak(redact(text)) : "Telegram is not connected"),
    morning: { state: () => (channel.sendable() ? notifier.morning.state() : "off"), send: (text, day) => svc.store.sent(morningKey(day)) !== null || (channel.sendable() && notifier.morning.send(text, day)) },
    onEvent(e) {
      try {
        relay.onEvent(e);
        notifier.onEvent(e);
      } catch (err) {
        d.log(`telegram: handling a ${e.type} event failed: ${msg(err)}`);
      }
    },
    // Closing cards never go to Telegram: the Stop hook builds one at every turn end of every manager, so a busy
    // manager sent the same (often stale) card every few minutes (owner bug 2026-12-15). Status goes out only on request.
    onCard() {},
    onNodeReports(node, items) {
      const filed: string[] = []; // filled as rows are stored, so a later failure does not lose what was filed
      try {
        fastLane.noteReports(node, items);
        notifier.onNodeReports(node, items, filed);
      } catch (err) {
        d.log(`telegram: reports from node ${node} were not relayed: ${msg(err)}`);
      }
      return filed;
    },
    centralSpeaks,
    onBrowserNeedsYou(note) {
      try {
        notifier.onBrowserNeedsYou(note);
      } catch (err) {
        d.log(`telegram: the needs-you of browser ${note.session} was not sent: ${msg(err)}`);
      }
    },
    onMessageWaiting(m) {
      try {
        notifier.onMessageWaiting(m);
      } catch (err) {
        d.log(`telegram: the notice of waiting message ${m.id} was not sent: ${msg(err)}`);
      }
    },
    ownerActiveAt: () => ownerAt,
    questionShown: (id) => { const o = owner(); return o !== null && svc.store.sent(questionKey(id))?.chatId === o.chatId; },
    redact,
    ready,
    async dispose() {
      clearInterval(timer);
      milestones.dispose();
      relay.dispose();
      await stopLoops().catch((err: unknown) => d.log(`telegram: stopping failed: ${msg(err)}`));
      svc.history?.close();
      gate.close();
    },
  };
}

/**
 * Waits up to `ms` for a Telegram `dispose()` (shutdown and handoff), so the next host's poller never overlaps this one.
 * A timeout is logged and the host carries on: an outbox row not yet started is still due for the next host, and one
 * already sending is recorded by this process if it lives long enough, else resent by the next host.
 */
export async function awaitTelegramStop(stopping: Promise<void> | undefined, log: (line: string) => void, ms = TELEGRAM_STOP_TIMEOUT_MS): Promise<void> {
  if (stopping && (await within(stopping, ms)) === "timeout") log(`telegram: the poller and outbox did not stop within ${ms} ms; carrying on`);
}
