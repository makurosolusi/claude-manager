import { useCallback, useEffect, useState } from "react";
import { playCue } from "./conversation.cue.ts";
import { useManagersSocket } from "./use.managers.ts";
import { audioUnlocked } from "./voice.browser.ts";

// A friend's message, on every open dashboard page: the frame `{ type: "peerMessage", ... }` from the host
// (review.notice.ts). `from` and `preview` are untrusted text, shown as plain text only.

/** As the host's ArrivalKind (peers.thread.ts). An older host sends none: each of its messages waits for the owner. */
export type PeerMessageKind = "request" | "answer" | "unanswered" | "handled";
export interface PeerMessage { type: "peerMessage"; id: string; threadId: string; from: string; preview: string; at: number; sound: boolean; port: number; kind?: PeerMessageKind }
/** The one notice on screen: every message it stands for, and the newest. */
export interface PeerNotice { ids: string[]; latest: PeerMessage }

/** As the host's BURST_MS: messages this close together ring once. */
const BURST_MS = 10_000;
const RANG_KEY = "cm.peer.rang";
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/**
 * The notice after `ev`: unchanged for a bad frame, or a message it already has unless that one turned out to be a request. A message
 * the reply desk handled never covers one that needs the owner.
 */
export function addNotice(cur: PeerNotice | null, ev: unknown): PeerNotice | null {
  const e = ev as Partial<PeerMessage> | null;
  if (!e || e.type !== "peerMessage" || typeof e.id !== "string" || typeof e.from !== "string" || typeof e.preview !== "string") return cur;
  const latest = e as PeerMessage;
  if (!cur) return { ids: [e.id], latest };
  const known = cur.ids.includes(e.id);
  if (known && (e.kind !== "request" || cur.latest.kind === "request")) return cur;
  return { ids: known ? cur.ids : [...cur.ids, e.id], latest: e.kind === "handled" ? cur.latest : latest };
}

/** The page is on the host's own computer: a loopback name at the dashboard's own port (a tunnel from elsewhere uses another name or port). */
export const sameComputer = (at: { hostname: string; port: string }, port: number): boolean => LOOPBACK.includes(at.hostname) && Number(at.port) === port;

/** Whether this tab makes the sound: never where the host already plays it, and only once a click has unlocked audio. */
export const tabPlays = (ev: PeerMessage, at: { hostname: string; port: string }, unlocked: boolean): boolean => ev.sound && unlocked && !sameComputer(at, ev.port);

interface RingDeps { storage?: Pick<Storage, "getItem" | "setItem">; locks?: Pick<LockManager, "request">; now?: () => number }

/** Runs `play` in one tab of this browser per burst: the stamp in storage, under a Web Lock where there is one (secure pages). */
export async function onceAcrossTabs(play: () => unknown, d: RingDeps = { storage: globalThis.localStorage, locks: globalThis.navigator?.locks }): Promise<void> {
  const now = d.now ?? Date.now;
  const claim = () => {
    try {
      if (now() - Number(d.storage?.getItem(RANG_KEY) ?? -BURST_MS) < BURST_MS) return;
      d.storage?.setItem(RANG_KEY, String(now()));
    } catch {
      // storage can be off in private modes: ring anyway
    }
    play();
  };
  if (!d.locks) return claim();
  await d.locks.request(RANG_KEY, claim);
}

/** Two soft tings on a context of their own, closed after. */
async function ring(): Promise<void> {
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    await playCue(ctx);
    await playCue(ctx);
  } finally {
    await ctx.close();
  }
}

const couldNotPlay = (err: unknown) => console.warn(`messages: the sound could not play: ${err instanceof Error ? err.message : String(err)}`);

/** Listens for the whole app; the notice stays until closed or opened. */
export function usePeerNotices(): { notice: PeerNotice | null; close: () => void } {
  const socket = useManagersSocket();
  const [notice, setNotice] = useState<PeerNotice | null>(null);
  const close = useCallback(() => setNotice(null), []);
  useEffect(() => {
    const had = new Set<string>(); // a closed notice must not come back with a repeated frame
    return socket.on("peerMessage", (ev: unknown) => {
      const n = addNotice(null, ev);
      if (!n) return;
      const key = n.latest.kind === "request" ? `${n.latest.id}:request` : n.latest.id;
      if (had.has(key)) return;
      had.add(n.latest.id).add(key);
      setNotice((cur) => addNotice(cur, ev));
      if (tabPlays(n.latest, location, audioUnlocked())) void onceAcrossTabs(() => void ring().catch(couldNotPlay));
    });
  }, [socket]);
  return { notice, close };
}
