import { useCallback, useEffect, useState } from "react";
import type { SocketEvent } from "./managers.socket.ts";
import { getSession, loadSession } from "./api.write.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";

// Manager voice in this browser: the per-browser switch, the audio unlock and the clip player. The host announces a spoken update with a live
// event `{ type: "voice", id, text, at }` (the type is defined here; the server frame that carries it is wired later). The clip itself is fetched
// with the page token (an <audio> src cannot send it) and played one at a time through one shared Audio element.

export interface VoiceEvent { type: "voice"; id: string; text: string; at: number }
export const BROWSER_VOICE_KEY = "cm.voice.browser";
export const PREF_EVENT = "cm-voice-browser-pref";
export const BLOCKED_TEXT = "This browser blocked sound. Click anywhere on the page, then try Test voice.";
const CLIP_ID = /^[\w-]{1,64}$/;
export const TOAST_MS = 8000;

let unlocked = false;
let blocked = false;
const safe = <T>(fn: () => T, otherwise: T): T => { try { return fn(); } catch { return otherwise; } }; // storage can be off in private modes

/** The per-browser switch: on unless the owner turned it off here. */
export const browserVoiceOn = (): boolean => safe(() => localStorage.getItem(BROWSER_VOICE_KEY) !== "off", true);
export function setBrowserVoice(on: boolean): void {
  safe(() => localStorage.setItem(BROWSER_VOICE_KEY, on ? "on" : "off"), undefined);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PREF_EVENT));
}
/** A click or key on the page unlocks audio; true the first time. */
export function noteInput(): boolean {
  const first = !unlocked;
  unlocked = true;
  return first;
}
export const audioUnlocked = (): boolean => unlocked;
/** Sound is allowed here: the switch is on and the page has been clicked. */
export const audioReady = (): boolean => unlocked && browserVoiceOn();
export const soundBlocked = (): boolean => blocked;
/** Test hook. */
export function resetVoiceBrowser(): void { unlocked = false; blocked = false; }

/** The minimal slice of an Audio element the player needs. */
export interface AudioLike { src: string; onended: ((e: Event) => unknown) | null; onerror: ((e: Event | string) => unknown) | null; play(): Promise<void> }
export interface PlayerDeps { audio: AudioLike; fetchClip: (id: string) => Promise<Blob | null>; makeUrl?: (b: Blob) => string; revoke?: (u: string) => void; onBlocked?: () => void }

/** Plays clips one at a time; a clip that is gone (404) or refused by the browser is skipped. */
export class ClipPlayer {
  private readonly queue: string[] = [];
  private busy = false;
  constructor(private readonly d: PlayerDeps) {}
  enqueue(id: string): void {
    if (!CLIP_ID.test(id)) return;
    this.queue.push(id);
    void this.drain();
  }
  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let id = this.queue.shift(); id !== undefined; id = this.queue.shift()) await this.playOne(id);
    } finally {
      this.busy = false;
    }
  }
  private async playOne(id: string): Promise<void> {
    const blob = await this.d.fetchClip(id).catch(() => null);
    if (!blob) return;
    const url = (this.d.makeUrl ?? URL.createObjectURL)(blob);
    const a = this.d.audio;
    try {
      await new Promise<void>((resolve, reject) => {
        a.onended = () => resolve();
        a.onerror = () => resolve();
        a.src = url;
        a.play().catch(reject);
      });
      blocked = false;
    } catch {
      blocked = true; // NotAllowedError: the browser wants a click first
      this.d.onBlocked?.();
    } finally {
      (this.d.revoke ?? URL.revokeObjectURL)(url);
    }
  }
}

/** GET /api/voice/clip/:id with the page token; null when the clip is gone. */
export async function fetchClip(id: string): Promise<Blob | null> {
  const once = async () => fetch(`${VOICE_API}/clip/${encodeURIComponent(id)}`, { cache: "no-store", headers: { "X-CM-Token": (getSession() ?? (await loadSession())).token ?? "" } });
  let res = await once();
  if (res.status === 403) { await loadSession(); res = await once(); }
  return res.ok ? res.blob() : null;
}

let herePlayer: ClipPlayer | null = null;
/** Plays one clip in this tab now (a preview or a test the owner clicked); the click itself unlocks sound. */
export function playClipHere(id: string): void {
  noteInput();
  herePlayer ??= new ClipPlayer({ audio: new Audio(), fetchClip, onBlocked: () => window.dispatchEvent(new Event(PREF_EVENT)) });
  herePlayer.enqueue(id);
}

/** What to do with one live event: the toast when the tab is visible, the sound when the switch is on and the tab is visible or unlocked. */
export function onVoiceEvent(ev: VoiceEvent, d: { visible: boolean; enqueue: (id: string) => void; toast: (t: { id: string; text: string }) => void }): void {
  if (ev.type !== "voice" || typeof ev.id !== "string" || typeof ev.text !== "string") return;
  if (d.visible) d.toast({ id: ev.id, text: ev.text });
  if (browserVoiceOn() && (d.visible || unlocked)) d.enqueue(ev.id);
}

/** Listens for the host's spoken updates for the whole app; returns the toast to show (null when none) and its close. */
export function useVoiceClips(): { toast: { id: string; text: string } | null; close: () => void } {
  const socket = useManagersSocket();
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);
  const close = useCallback(() => setToast(null), []);
  useEffect(() => {
    const player = new ClipPlayer({ audio: new Audio(), fetchClip, onBlocked: () => window.dispatchEvent(new Event(PREF_EVENT)) });
    return socket.on("voice" as SocketEvent, (ev: VoiceEvent) =>
      onVoiceEvent(ev, { visible: document.visibilityState === "visible", enqueue: (id) => player.enqueue(id), toast: setToast }));
  }, [socket]);
  return { toast, close };
}
