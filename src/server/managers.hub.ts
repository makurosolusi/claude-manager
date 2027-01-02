import type { ServerWebSocket } from "bun";
import { HostCallError, HostDownError, hostCall, hostSubscribe } from "../host/host.client.ts";
import { GLOBAL_FEED } from "../host/host.dispatch.ts";
import type { HostEvent } from "../host/host.types.ts";
import type { PeerMessageFrame } from "../host/review.notice.ts";
import type { VoiceModeEvent } from "../voice/voice.types.ts";
import { createDriveRelay, type DriveRelayDeps } from "./drive.relay.ts";
import { withHealthLinks } from "./managers.service.ts";
import { WS_CLOSE, type ServerFrame } from "./managers.types.ts";
import { isPrivacy, maskPaths, privateApproval, privateRecord } from "./privacy.state.ts";
import { createEarsPage, type EarsPageDeps } from "./voice.ears.page.ts";
import { createVoiceRelay, type PagesOpen, type VoiceRelayDeps } from "./voice.relay.ts";

// Host feeds behind GET /api/managers/ws (PLAN/10 §12): one host subscription per manager, fanned out to every
// socket subscribed to it. While the host is down the re-subscribe backs off RESUBSCRIBE_MIN_MS → RESUBSCRIBE_MAX_MS.

/** Frames for owner tabs (a drive op for one of them), not for the watchers of one manager. */
type Announced = Extract<HostEvent, { type: "voice" | "show" | "drive" | "peerMessage" | "sound" | "peopleChat" | "peerDirectory" }> | VoiceModeEvent;
const isAnnounced = (e: { type: string }): e is Announced => e.type === "voice" || e.type === "show" || e.type === "drive" || e.type === "voiceMode" || e.type === "peerMessage" || e.type === "sound" || e.type === "peopleChat" || e.type === "peerDirectory";

export const MAX_BUFFERED_BYTES = 1024 * 1024;
/** First delay before re-subscribing after the host connection ended (host restart); doubles per failure. */
export const RESUBSCRIBE_MIN_MS = 1000;
export const RESUBSCRIBE_MAX_MS = 15_000;
/** Up to this fraction is added at random, so many feeds don't hit a restarting host in lockstep. */
export const RESUBSCRIBE_JITTER = 0.2;
const OPEN = 1;

export interface WsData {
  deviceId: string | null;
  hello: boolean;
  subs: Set<string>;
  helloTimer: ReturnType<typeof setTimeout> | null;
  /** Drive (T-838): when the tab last sent `dactive` and whether it was visible then; unset until its first `dactive`. */
  activeAt?: number;
  visible?: boolean;
  /** The page is on the computer this server runs on, for the choice of the page that reads replies aloud. */
  here?: boolean;
}
export type Ws = ServerWebSocket<WsData>;

export interface FeedOptions {
  maxBufferedBytes?: number;
  /** First re-subscribe delay (tests shorten it); doubles up to resubscribeMaxMs. */
  resubscribeMs?: number;
  resubscribeMaxMs?: number;
  /** Defaults to `hostSubscribe` / host `status`; injectable for tests. */
  subscribe?: typeof hostSubscribe;
  status?: (managerId: string) => Promise<{ events: unknown[] }>;
  /** The sockets a `voice` clip announcement or a `show` offer goes to (every owner tab, whatever manager it watches); none by default. */
  voiceTo?: () => Iterable<Ws>;
  /** Drive relay timing and its host `ui.drive.done` call; injectable for tests. */
  drive?: Pick<DriveRelayDeps, "done" | "timeoutMs" | "now">;
  /** Voice relay timing and who watches this computer's screen; injectable for tests. */
  voice?: Pick<VoiceRelayDeps, "times" | "now" | "viewed">;
  /** The host's `voice.ears`; injectable for tests. */
  ears?: EarsPageDeps["call"];
}

/** How many recent clip ids are remembered: every manager feed carries the same broadcast, a tab must get it once. */
const VOICE_SEEN_MAX = 50;

interface Feed {
  clients: Set<Ws>;
  stop: (() => void) | null;
  retry: ReturnType<typeof setTimeout> | null;
  /** Next re-subscribe delay; back to the minimum once a snapshot arrives. */
  delay: number;
  /** The host snapshot arrived; later joiners need their own catch-up snapshot. */
  synced: boolean;
  /** Bumped per host connection, so callbacks of an old one are ignored. */
  gen: number;
}

/** Per-manager host feeds: `join`/`leave` per socket, `send` with the buffer cap, `stop` drops every feed. */
export function createFeeds(opts: FeedOptions = {}) {
  const o = {
    maxBuffered: opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES,
    minMs: opts.resubscribeMs ?? RESUBSCRIBE_MIN_MS,
    maxMs: opts.resubscribeMaxMs ?? RESUBSCRIBE_MAX_MS,
    voiceTo: opts.voiceTo ?? (() => []),
    subscribe: opts.subscribe ?? hostSubscribe,
    status: opts.status ?? ((managerId: string) => hostCall<{ events: unknown[] }>({ verb: "status", args: { managerId } })),
  };
  const feeds = new Map<string, Feed>();
  const voiceSeen = new Set<string>();
  // A drive op goes to one owner tab out of voiceTo (so a read-only dashboard gets none).
  const drive = createDriveRelay({ ...opts.drive, send: (ws, e) => send(ws, e), tabs: () => o.voiceTo() });
  let pagesFailed = false; // said once, until a call works again
  const pages = (n: PagesOpen) => void hostCall({ verb: "voice.pages", args: { ...n } }, { gapRetry: false }).then( // no retry: the next one is a minute away
    () => void (pagesFailed = false),
    (err: Error) => {
      if (!pagesFailed) console.warn(`dashboard: voice.pages: ${err.message}`);
      pagesFailed = true;
    },
  );
  const ears = createEarsPage({ relay: () => voice, call: opts.ears ?? ((args) => hostCall({ verb: "voice.ears", args }, { gapRetry: false })) });
  const voice: ReturnType<typeof createVoiceRelay> = createVoiceRelay({ pages, ears, ...opts.voice, send: (ws, e) => (ears.is(ws) ? ears.hear(e) : send(ws, e)) });

  function send(ws: Ws, frame: ServerFrame | VoiceModeEvent) {
    if (ws.readyState !== OPEN) return;
    const shown = frame.type === "status" ? { ...frame, manager: privateRecord(frame.manager) } : frame.type === "approval" ? { ...frame, approval: privateApproval(frame.approval) }
      : frame.type === "show" ? { ...frame, label: maskPaths(frame.label) }
      : frame.type === "peerMessage" && isPrivacy() ? { ...frame, from: maskPaths(frame.from), preview: "" } : frame;
    ws.send(JSON.stringify(shown));
    if (ws.getBufferedAmount() > o.maxBuffered) ws.close(WS_CLOSE.tooSlow, `send buffer over ${o.maxBuffered} bytes; reconnect to re-sync`);
  }

  function drop(id: string) {
    const feed = feeds.get(id);
    if (!feed) return;
    feeds.delete(id);
    if (feed.retry) clearTimeout(feed.retry);
    feed.stop?.();
  }

  function retry(id: string, feed: Feed, gen: number) {
    if (feeds.get(id) !== feed || feed.gen !== gen || feed.retry) return;
    feed.stop?.();
    feed.stop = null;
    feed.synced = false;
    const wait = feed.delay * (1 + Math.random() * RESUBSCRIBE_JITTER);
    feed.delay = Math.min(feed.delay * 2, o.maxMs);
    feed.retry = setTimeout(() => {
      feed.retry = null;
      if (feeds.get(id) === feed) connect(id, feed);
    }, wait);
  }

  /**
   * A show offer or a voice-replies switch reaches every hello'd owner socket once, even if several manager feeds carry it; a drive op and
   * a spoken clip go to one page, picked by their relays. A message is told once per kind: one that was handled may turn out to be only read, or a request.
   */
  function announce(event: Announced) {
    const id = event.type === "peopleChat" ? `peopleChat:${event.at}` : event.type === "peerMessage" ? `${event.id}:${(event as Partial<PeerMessageFrame>).kind ?? ""}` : event.id;
    if (voiceSeen.has(id)) return;
    voiceSeen.add(id);
    if (voiceSeen.size > VOICE_SEEN_MAX) voiceSeen.delete(voiceSeen.values().next().value!);
    if (event.type === "drive") return drive.deliver(event);
    if (event.type === "voice") return voice.announce(event);
    toOwnerTabs(event);
  }

  function toOwnerTabs(event: Parameters<typeof send>[1]) {
    for (const ws of o.voiceTo()) if (ws.data.hello) send(ws, event);
  }

  function connect(id: string, feed: Feed) {
    const gen = ++feed.gen;
    const onEvent = (event: HostEvent) => {
      if (feed.gen !== gen) return;
      if (isAnnounced(event)) return announce(event);
      if (event.type === "work" || event.type === "ears") return; // from the host-wide feed, once
      if (event.type === "snapshot") [feed.synced, feed.delay] = [true, o.minMs];
      // Health is masked per client: another device sees Claude Code binaries by file name only.
      const frameFor = (local: boolean): ServerFrame => (event.type === "health" ? { ...event, health: withHealthLinks(event.health, local) } : event);
      const [here, away] = [frameFor(true), frameFor(false)];
      for (const ws of feed.clients) send(ws, ws.data.deviceId === null ? here : away);
    };
    feed.stop = o.subscribe(id, onEvent, {
      onError(err) {
        if (feed.gen !== gen) return;
        if (err instanceof HostCallError) {
          for (const ws of feed.clients) send(ws, { type: "error", managerId: id, status: err.status, error: err.message });
          for (const ws of feed.clients) ws.data.subs.delete(id);
          return drop(id);
        }
        if (err instanceof HostDownError) return retry(id, feed, gen);
        console.warn(`dashboard: host events for ${id}: ${err.message}`);
      },
      onClose: () => retry(id, feed, gen),
    });
  }

  function join(id: string, ws: Ws) {
    ws.data.subs.add(id);
    const feed = feeds.get(id);
    if (!feed) {
      const fresh: Feed = { clients: new Set([ws]), stop: null, retry: null, delay: o.minMs, synced: false, gen: 0 };
      feeds.set(id, fresh);
      return connect(id, fresh);
    }
    feed.clients.add(ws);
    if (!feed.synced) return; // the host's own snapshot is on its way to every client
    // ponytail: catch-up via `status` can miss or repeat an ev sent between its reply and now; the UI dedupes by event id.
    o.status(id).then(
      (v) => send(ws, { type: "snapshot", managerId: id, events: v.events }),
      (err: Error) => send(ws, { type: "error", managerId: id, error: `snapshot for ${id}: ${err.message}` }),
    );
  }

  function leave(id: string, ws: Ws) {
    ws.data.subs.delete(id);
    const feed = feeds.get(id);
    feed?.clients.delete(ws);
    if (feed && feed.clients.size === 0) drop(id);
  }

  /** One frame to every page that has this chat open. */
  function tell(id: string, frame: ServerFrame) {
    for (const ws of feeds.get(id)?.clients ?? []) send(ws, frame);
  }

  // One host-wide subscription while an owner tab is hello'd, so a clip reaches a tab on any page, not only one watching a manager.
  const watchers = new Set<Ws>();
  let global: { stop: (() => void) | null; retry: ReturnType<typeof setTimeout> | null; delay: number } | null = null;

  function connectGlobal(g: NonNullable<typeof global>) {
    const lost = () => {
      if (global !== g || g.retry) return;
      ears.lost();
      // The host went away (told once, not at every retry): pages read again and see it.
      if (g.delay === o.minMs) toOwnerTabs({ type: "work", id: crypto.randomUUID(), managerIds: [] });
      g.stop?.();
      g.stop = null;
      g.retry = setTimeout(() => { g.retry = null; if (global === g) connectGlobal(g); }, g.delay * (1 + Math.random() * RESUBSCRIBE_JITTER));
      g.delay = Math.min(g.delay * 2, o.maxMs);
    };
    g.stop = o.subscribe(GLOBAL_FEED, (event) => {
      g.delay = o.minMs;
      if (event.type === "work") toOwnerTabs(event);
      else if (event.type === "ears") ears.onEvent(event);
      else if (isAnnounced(event)) announce(event);
    }, { onError: (err) => (err instanceof HostCallError ? console.warn(`dashboard: host-wide events: ${err.message}`) : lost()), onClose: lost });
  }

  function watchVoice(ws: Ws, page?: unknown) {
    watchers.add(ws);
    voice.join(ws, page, ws.data?.here);
    if (!global) connectGlobal((global = { stop: null, retry: null, delay: o.minMs }));
  }

  function unwatchVoice(ws: Ws) {
    voice.leave(ws);
    if (!watchers.delete(ws) || watchers.size > 0 || !global) return;
    if (global.retry) clearTimeout(global.retry);
    global.stop?.();
    global = null;
  }

  return {
    send,
    join,
    leave,
    tell,
    watchVoice,
    unwatchVoice,
    drive,
    voice,
    ears,
    stop() {
      drive.stop();
      ears.stop();
      voice.stop();
      [...feeds.keys()].forEach(drop);
      watchers.clear();
      if (global?.retry) clearTimeout(global.retry);
      global?.stop?.();
      global = null;
    },
  };
}
