import { useCallback, useEffect, useRef, useState } from "react";
import { APP_SOUND_OF, BURST_MS, ringFor, SOFT_VOLUME, tellsMore, type Ring, type RingEvent } from "../../sounds/sounds.ring.ts";
import { appSoundWav } from "../../sounds/sounds.synth.ts";
import { DEFAULT_SOUND_VOLUME } from "../../sounds/sounds.types.ts";
import { useManagersSocket } from "./use.managers.ts";
import { audioUnlocked } from "./voice.browser.ts";

// A message from another device, on every open dashboard page: the frame `{ type: "peerMessage", ... }` from the host
// (review.notice.ts), as one pop-up card per conversation. `from` and `preview` are untrusted text, shown as plain text only.

/** As the host's ArrivalKind (peers.thread.ts). An older host sends none: each of its messages waits for the owner. */
export type PeerMessageKind = "request" | "answer" | "unanswered" | "handled" | "read";
export interface PeerMessage { type: "peerMessage"; id: string; threadId: string; from: string; preview: string; at: number; sound: boolean; port: number; kind?: PeerMessageKind }
/** The card of one conversation: every message it stands for and the newest to show; a higher `seq` sits on top. */
export interface PopupCard { thread: string; ids: string[]; keys: string[]; latest: PeerMessage; seq: number }

/** When this browser last rang, and when it last did for a request. */
const RANG_KEY = "cm.peer.rang";
const RANG_REQUEST_KEY = "cm.peer.rang.request";
/** Messages whose card was closed or acted on, in any tab. */
export const CLOSED_KEY = "cm.peer.closed";
const KEYS_MAX = 200;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

export const isFrame = (ev: unknown): ev is PeerMessage => {
  const e = ev as Partial<PeerMessage> | null;
  return !!e && e.type === "peerMessage" && typeof e.id === "string" && typeof e.threadId === "string" && typeof e.from === "string" && typeof e.preview === "string";
};

/** A message acts once, and once more as a request or as one a manager only read (tellsMore): those have a key of their own. */
export const frameKey = (m: PeerMessage): string => (m.kind === "request" || m.kind === "read" ? `${m.id}:${m.kind}` : m.id);

/** The owner has to see it: nobody answered. Its card stays until he closes, opens or answers it. */
export const needsOwner = (m: PeerMessage): boolean => m.kind !== "handled";

/**
 * The cards after `ev`: unchanged for a message it already has unless there is more to tell of that one. A message the reply desk
 * handled never covers one that needs the owner.
 */
export function addCard(cards: readonly PopupCard[], ev: PeerMessage): readonly PopupCard[] {
  const cur = cards.find((c) => c.thread === ev.threadId);
  const seq = cards.reduce((n, c) => Math.max(n, c.seq), 0) + 1;
  if (!cur) return [...cards, { thread: ev.threadId, ids: [ev.id], keys: [frameKey(ev)], latest: ev, seq }];
  const known = cur.ids.includes(ev.id);
  if (known && !tellsMore(cur.latest.kind, ev.kind)) return cards;
  const covered = ev.kind === "handled" && needsOwner(cur.latest);
  const next = { ...cur, ids: known ? cur.ids : [...cur.ids, ev.id], keys: [...cur.keys, frameKey(ev)], latest: covered ? cur.latest : ev, seq };
  return cards.map((c) => (c === cur ? next : c));
}

type Store = Pick<Storage, "getItem" | "setItem">;
const local = (): Store | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/** A capped list of message keys shared by the tabs of this browser. */
export function readKeys(name: string, s: Store | undefined = local()): string[] {
  try {
    const list = JSON.parse(s?.getItem(name) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((k) => typeof k === "string") : [];
  } catch {
    return []; // storage off or a corrupt entry reads as empty
  }
}
export function addKeys(name: string, keys: readonly string[], s: Store | undefined = local()): void {
  try {
    s?.setItem(name, JSON.stringify([...new Set([...readKeys(name, s), ...keys])].slice(-KEYS_MAX)));
  } catch (err) {
    console.warn(`messages: could not remember ${keys.length} message(s) in ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The cards another tab has not closed: a card goes once its newest message is in `closed`. */
export const dropClosed = (cards: readonly PopupCard[], closed: readonly string[]): readonly PopupCard[] => {
  const left = cards.filter((c) => !closed.includes(frameKey(c.latest)));
  return left.length === cards.length ? cards : left;
};

/** Whether the location hash is this conversation in the Inbox ("t:" a thread, "w:" waiting messages without one). */
export function showsThread(hash: string, thread: string): boolean {
  if (!hash.startsWith("#/inbox?")) return false;
  return new URLSearchParams(hash.slice(hash.indexOf("?") + 1)).get("c")?.slice(2) === thread;
}

/** The page is on the host's own computer: a loopback name at the dashboard's own port (a tunnel from elsewhere uses another name or port). */
export const sameComputer = (at: { hostname: string; port: string }, port: number): boolean => LOOPBACK.includes(at.hostname) && Number(at.port) === port;

/** Whether this tab makes the sound: never where the host already plays it, and only once a click has unlocked audio. */
export const tabPlays = (ev: Pick<PeerMessage, "sound" | "port">, at: { hostname: string; port: string }, unlocked: boolean): boolean => ev.sound && unlocked && !sameComputer(at, ev.port);

interface RingDeps { storage?: Pick<Storage, "getItem" | "setItem">; locks?: Pick<LockManager, "request">; now?: () => number }

/** Runs `play` in one tab of this browser per burst: the stamp in storage, under a Web Lock where there is one (secure pages). */
export async function onceAcrossTabs(event: RingEvent, play: () => unknown, d: RingDeps = { storage: globalThis.localStorage, locks: globalThis.navigator?.locks }): Promise<void> {
  const now = d.now ?? Date.now;
  const claim = () => {
    const request = event === "request"; // rings after a softer one, as on the host (createBurst)
    try {
      if (now() - Number(d.storage?.getItem(request ? RANG_REQUEST_KEY : RANG_KEY) ?? -BURST_MS) < BURST_MS) return;
      d.storage?.setItem(RANG_KEY, String(now()));
      if (request) d.storage?.setItem(RANG_REQUEST_KEY, String(now()));
    } catch {
      // storage can be off in private modes: ring anyway
    }
    play();
  };
  if (!d.locks) return claim();
  await d.locks.request(RANG_KEY, claim);
}

/** The event's own app sound, on a context that is closed after. A sound picked in Settings is a file on the host's computer: it plays there only. */
export async function ring(r: Ring): Promise<void> {
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    const source = ctx.createBufferSource(), volume = ctx.createGain();
    source.buffer = await ctx.decodeAudioData(appSoundWav(APP_SOUND_OF[r.event]).buffer);
    volume.gain.value = DEFAULT_SOUND_VOLUME * (r.soft ? SOFT_VOLUME : 1);
    source.connect(volume).connect(ctx.destination);
    const ended = new Promise<void>((done) => { source.onended = () => done(); });
    source.start();
    await ended;
  } finally {
    await ctx.close();
  }
}

export const couldNotPlay = (err: unknown) => console.warn(`messages: the sound could not play: ${err instanceof Error ? err.message : String(err)}`);

/**
 * Listens for the whole app. `onArrival` hears each new message once per tab. A card stays until closed here or in another tab, or
 * until its conversation is on screen (none is made for that one: the message is already there, with the sound only).
 */
export function usePopupCards(onArrival: (m: PeerMessage) => void): { cards: readonly PopupCard[]; close: (card: PopupCard) => void } {
  const socket = useManagersSocket();
  const [cards, setCards] = useState<readonly PopupCard[]>([]);
  const arrived = useRef(onArrival);
  arrived.current = onArrival;
  const close = useCallback((card: PopupCard) => {
    addKeys(CLOSED_KEY, card.keys);
    setCards((all) => all.filter((c) => c.thread !== card.thread));
  }, []);
  useEffect(() => {
    const had = new Set<string>(); // a closed card must not come back with a repeated frame
    const open = (thread: string) => document.visibilityState === "visible" && showsThread(location.hash, thread);
    const seen = () => setCards((all) => {
      const gone = all.filter((c) => open(c.thread));
      if (!gone.length) return all;
      addKeys(CLOSED_KEY, gone.flatMap((c) => c.keys));
      return all.filter((c) => !gone.includes(c));
    });
    const elsewhere = (e: StorageEvent) => { if (e.key === CLOSED_KEY) setCards((all) => dropClosed(all, readKeys(CLOSED_KEY))); };
    addEventListener("hashchange", seen);
    addEventListener("storage", elsewhere);
    document.addEventListener("visibilitychange", seen);
    const off = socket.on("peerMessage", (ev: unknown) => {
      if (!isFrame(ev)) return;
      const key = frameKey(ev);
      if (had.has(key) || readKeys(CLOSED_KEY).includes(key)) return;
      had.add(ev.id).add(key);
      if (open(ev.threadId)) addKeys(CLOSED_KEY, [key]);
      else setCards((all) => addCard(all, ev));
      arrived.current(ev);
      const r = ringFor(ev.kind);
      if (tabPlays(ev, location, audioUnlocked())) void onceAcrossTabs(r.event, () => void ring(r).catch(couldNotPlay));
    });
    return () => {
      off();
      removeEventListener("hashchange", seen);
      removeEventListener("storage", elsewhere);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [socket]);
  return { cards, close };
}
