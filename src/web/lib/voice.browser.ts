import { useCallback, useEffect, useState } from "react";
import { getSession, loadSession } from "./api.write.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";
import { anyCalled, forgetCalls, onCalled, resetCalled, wasCalled } from "./voice.called.ts";
import { clipQueued, clipState, endTalkClips, resetGiven } from "./voice.given.ts";
import { ClipQueue, SEQ_WAIT_MS, type QueuedClip } from "./voice.queue.ts";
import { isRecording } from "./shortcuts.keys.ts";
import { addSpeechPlayer, getSpeech, onSpeechChange, onSpeechKey, speechChanged, stopAllSpeech } from "./voice.stop.ts";
import { listenVoice, tellPage } from "./voice.told.ts";
import { clipEnded, clipStarted, noteClipText } from "./subtitle.store.ts";
import { atNextGesture, markLoaded, onTabAudioOpen, resetTabAudio, tabAudio, tabAudioOpen } from "./voice.unlock.ts";

export { listenVoice, tellPage };

// Manager voice in this browser: the per-browser switch, the audio unlock and the clip player. The host announces a spoken update with a live
// event `{ type: "voice", id, text, at }` (the type is defined here; the server frame that carries it is wired later). The clip itself is fetched
// with the page token (an <audio> src cannot send it) and played one at a time through one shared Audio element.

/** `managerId`: whose reply this clip reads out, `msgId`: which of its messages (a newer host only). A streamed reply tags each clip with its `turn` and `seq` and closes the
 *  turn with an `end` frame (empty text, an id that is not a clip). `elsewhere`: another page reads it aloud; `again`: another page was
 *  reading it and this one goes on, so its toast was shown. */
export interface VoiceEvent { type: "voice"; id: string; text: string; at: number; managerId?: string; msgId?: string; turn?: string; seq?: number; end?: boolean; stop?: boolean; elsewhere?: boolean; again?: boolean }
export const BROWSER_VOICE_KEY = "cm.voice.browser";
export const PREF_EVENT = "cm-voice-browser-pref";
export const BLOCKED_TEXT = "This browser blocked sound. Click anywhere on the page, then try Test voice.";
const CLIP_ID = /^[\w-]{1,64}$/;
export const isClipId = (id: string): boolean => CLIP_ID.test(id);
export const TOAST_MS = 8000;

let unlocked = false;
let blocked = false;
/** A conversation in this tab takes the clips it wants (true) before the toast and the shared player see them. */
let claim: ((ev: VoiceEvent) => boolean) | null = null;
/** Reply turns that already showed their toast (one per turn, not one per sentence). */
const toasted: string[] = [];
const TOASTED_MAX = 32;
const safe = <T>(fn: () => T, otherwise: T): T => { try { return fn(); } catch { return otherwise; } }; // storage can be off in private modes

/** The per-browser switch: on unless the owner turned it off here. */
export const browserVoiceOn = (): boolean => safe(() => localStorage.getItem(BROWSER_VOICE_KEY) !== "off", true);
export function setBrowserVoice(on: boolean): void {
  safe(() => localStorage.setItem(BROWSER_VOICE_KEY, on ? "on" : "off"), undefined);
  voiceSwitched(on);
}
/** The switch was turned, here or in another tab of this browser. */
export function voiceSwitched(on = browserVoiceOn()): void {
  asked = null; // the switch is his newer word
  forgetCalls(on);
  tellPage(); // first: another page may read on what this one drops
  if (!on) { dropHeld(); shared?.stop(); } // also beside a conversation, which goes on
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PREF_EVENT));
}
/** A click or key on the page; true the first time. */
export function noteInput(): boolean {
  const first = !unlocked;
  unlocked = true;
  return first;
}
/** Sound can play here: the tab's audio element has been opened (where there is no `Audio`, a click or key is enough). */
export const audioUnlocked = (): boolean => (typeof Audio === "function" ? tabAudioOpen() : unlocked);
/** The answer he asked to hear with Read aloud: its message ids, the turn that reads it, and whether that turn has ended. */
let asked: { ids: Set<string>; turn?: string; ended?: boolean } | null = null;
/** He pressed Read aloud: it sounds also with voice switched off here; the switch stays as it is. */
export function askSpeech(ids: string[]): void {
  asked = { ids: new Set(ids) };
  tellPage(true);
}
/** Nothing of it is coming any more. */
export function dropSpeechAsk(): void {
  if (!asked) return;
  asked = null;
  tellPage();
}
const settleAsk = (): void => { if (asked?.ended && getSpeech().state === "idle") dropSpeechAsk(); };
onSpeechChange(settleAsk);
onCalled(tellPage); // he called a manager by voice: like Read aloud, its answer sounds here whatever the switch says
/** Sound is wanted here: the switch is on, a conversation is taking clips, or he asked for an answer or called for one. */
export const soundOn = (): boolean => browserVoiceOn() || claim !== null || asked !== null || anyCalled();
/** A conversation runs here. */
export const talking = (): boolean => claim !== null;
/** Sound is allowed here: it can play and is wanted. */
export const audioReady = (): boolean => audioUnlocked() && soundOn();
export const soundBlocked = (): boolean => blocked;
onTabAudioOpen(() => window.dispatchEvent(new Event(PREF_EVENT))); // the host hears `audio: true` at once

/** Players with a clip the browser refused, waiting for a gesture. */
const holding = new Set<ClipPlayer>();
const holdListeners = new Set<() => void>();
export const clipHeld = (): boolean => holding.size > 0;
export function onClipHeld(changed: () => void): () => void {
  holdListeners.add(changed);
  return () => void holdListeners.delete(changed);
}
const heldChanged = () => { for (const changed of holdListeners) changed(); };
/** Voice was switched off: a clip still waiting for a click is not played after all. */
export function dropHeld(): void { for (const p of [...holding]) p.stop(); }

/** Test hook. */
export function resetVoiceBrowser(): void {
  unlocked = false; blocked = false; claim = null; asked = null; toasted.length = 0; holding.clear();
  shared?.dispose(); shared = null;
  resetCalled();
  resetTabAudio();
  resetGiven();
}

/** Sets (or with null drops) the conversation's claim; tells the host at once, so spoken replies are routed to this tab. */
export function claimClips(fn: ((ev: VoiceEvent) => boolean) | null): void {
  claim = fn;
  if (!fn) setTimeout(() => { endTalkClips(); tellPage(); }, 0); // not at once: a page that is closing leaves them for the next page to read
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PREF_EVENT));
}

/** The minimal slice of an Audio element the player needs. */
export interface AudioLike { src: string; onended: ((e: Event) => unknown) | null; onerror: ((e: Event | string) => unknown) | null; play(): Promise<void>; pause?(): void; currentTime?: number; duration?: number }
export interface PlayerDeps { audio: AudioLike; fetchClip: (id: string) => Promise<Blob | null>; makeUrl?: (b: Blob) => string; revoke?: (u: string) => void; onBlocked?: () => void }

/** Clips fetched before their turn to play, so a line that hangs does not leave a silence between sentences. */
const AHEAD_MAX = 3;

/** `blob` undefined: the request itself failed, so it is made once more. */
interface Fetched { id: string; blob: Promise<Blob | null | undefined> }

/** Plays clips one at a time in turn order (`ClipQueue`), fetching the next ones while one plays; a clip that is gone (404) or unreadable is
 *  skipped, one the browser refuses without a click stays first in line until the next gesture.
 *  Every player is one of the tab's speech players (voice.stop.ts): `stopAllSpeech` stops it with the others. */
export class ClipPlayer {
  private readonly q = new ClipQueue();
  private busy = false;
  private ahead: Fetched[] = []; // in play order
  private retry: ReturnType<typeof setTimeout> | null = null;
  private cuts = 0; // one per stop: a clip fetched or started before it is not played
  private end: (() => void) | null = null; // ends the clip playing now
  private live = false; // a clip is being fetched or played (not one a stop already cut)
  private gap: ReturnType<typeof setTimeout> | null = null; // between two sentences of a reply that goes on: for a moment it still speaks
  private held = false; // paused by the owner
  private go: (() => void) | null = null; // lets the clip that waits for the end of the pause play
  private play: (() => void) | null = null; // starts (or goes on with) the clip in the audio element
  private tries = 0; // one per play() and pause(): the answer to an older play() no longer counts
  private readonly owners = new Map<string, string | undefined>(); // clip id -> whose voice
  private owner: string | undefined;
  private readonly off: () => void;
  constructor(private readonly d: PlayerDeps) {
    this.off = addSpeechPlayer({ active: () => this.active(), stop: () => this.stop(), pause: () => this.pause(), resume: () => this.resume(), paused: () => this.held, who: () => this.owner });
  }
  private active(): boolean { return this.live || this.q.pending() || (this.gap !== null && this.q.open()); }
  /** Stops the clip playing now and drops the rest of its reply (late clips of its turn too); true when something played or waited. */
  stop(): boolean {
    const was = this.active();
    this.live = false;
    this.cuts++;
    this.q.cut();
    this.ahead = [];
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.endGap();
    this.quiet();
    this.play = null;
    this.end?.();
    this.release();
    for (const id of this.owners.keys()) clipState(id, "end");
    // A stop after a clip of it came is meant for it; the one the host sends just before a new reading is not.
    if (asked?.turn !== undefined) {
      asked = null;
      queueMicrotask(() => tellPage()); // not inside the stop of the other players
    }
    return was;
  }
  /** Holds the clip where it is; until `resume` nothing starts, what comes meanwhile waits in the queue. */
  private pause(): void {
    this.held = true;
    if (this.play) this.quiet();
  }
  private resume(): void {
    this.release();
    this.play?.();
    if (this.gap) this.startGap();
  }
  private release(): void { this.held = false; this.go?.(); this.go = null; }
  private quiet(): void {
    this.tries++;
    if (!this.play) return; // no clip of ours in the element: it may be opening (voice.unlock.ts)
    try { this.d.audio.pause?.(); } catch { /* an element that cannot pause has nothing playing */ }
  }
  private endGap(): void { if (this.gap) clearTimeout(this.gap); this.gap = null; }
  /** Waits for the next sentence as long as a missing one is waited for; a pause makes that wait last. */
  private startGap(): void {
    this.endGap();
    this.gap = setTimeout(() => { if (this.held) return; this.gap = null; speechChanged(); }, SEQ_WAIT_MS);
  }
  /** Stops and leaves the tab's speech players (the app unmounts). */
  dispose(): void { this.stop(); this.off(); }
  /** A clip id, or a live clip with its turn and seq (an `end` frame only closes its turn; it is never fetched). A newer turn lets the
   *  clip playing now finish, then plays instead of what is left of the older one. */
  enqueue(c: string | QueuedClip): void {
    const clip = typeof c === "string" ? { id: c } : c;
    if (!clip.end && !CLIP_ID.test(clip.id)) return;
    if (!this.q.push(clip, Date.now())) return speechChanged(); // an end frame may still have closed its turn
    if (!clip.end) this.owners.set(clip.id, clip.managerId);
    clipQueued(clip, "tab");
    if (this.busy) { if (!clip.end) this.live = true; this.fill(); }
    else void this.drain();
    speechChanged();
  }
  private load(): Fetched | null {
    const id = this.q.next(Date.now());
    return id === null ? null : { id, blob: this.d.fetchClip(id).catch(() => undefined) };
  }
  private fill(): void {
    while (this.ahead.length < AHEAD_MAX) {
      const c = this.load();
      if (!c) return;
      this.ahead.push(c);
    }
  }
  private fetchAgain(id: string): Promise<Blob | null> {
    return this.d.fetchClip(id).catch((err: unknown) => {
      console.warn(`[voice] clip ${id} skipped, it could not be fetched twice:`, err);
      return null;
    });
  }
  private async unpaused(k: number): Promise<void> {
    while (this.held && k === this.cuts) await new Promise<void>((r) => { this.go = r; });
  }
  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    try {
      for (let cur = this.ahead.shift() ?? this.load(); cur; cur = this.ahead.shift() ?? this.load()) {
        this.live = true;
        const k = this.cuts;
        if (this.owner === undefined) this.owner = this.owners.get(cur.id);
        let blob = await cur.blob;
        await this.unpaused(k);
        if (k !== this.cuts || this.q.stale(cur.id)) continue; // stopped meanwhile, or fetched ahead but a newer turn came since
        this.fill(); // fetched while this one plays
        this.owner = this.owners.get(cur.id);
        speechChanged();
        if (blob === undefined) {
          blob = await this.fetchAgain(cur.id);
          await this.unpaused(k);
          if (k !== this.cuts || this.q.stale(cur.id)) continue;
        }
        if (blob) await this.playThrough(blob, cur.id);
        if (k === this.cuts) clipState(cur.id, "end");
      }
    } finally {
      this.busy = false;
      this.live = false;
      if (this.q.open()) this.startGap(); else this.endGap();
      if (!this.active()) { this.owners.clear(); this.owner = undefined; }
      speechChanged();
    }
    const wait = this.q.retryIn(Date.now()); // a missing chunk: the clips after it play once the wait is over
    if (wait !== null) this.retry = setTimeout(() => void this.drain(), wait);
  }
  /** Plays the clip; a refused one is tried again at each gesture, until a stop or a newer reply drops it. */
  private async playThrough(blob: Blob, id: string): Promise<void> {
    const k = this.cuts;
    try {
      while (await this.playOne(blob, id)) {
        holding.add(this);
        heldChanged();
        await this.nextGesture();
        await this.unpaused(k);
        if (k !== this.cuts || this.q.stale(id)) return;
      }
    } finally {
      this.unhold();
    }
  }
  private unhold(): void { if (holding.delete(this)) heldChanged(); }
  /** Resolves at the next gesture, or when a stop releases the wait. */
  private nextGesture(): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => { off(); resolve(); };
      const off = atNextGesture(done);
      this.go = done;
    });
  }
  /** True when the browser refused the clip for want of a click. */
  private async playOne(blob: Blob, id: string): Promise<boolean> {
    const url = (this.d.makeUrl ?? URL.createObjectURL)(blob);
    const a = this.d.audio;
    const k = this.cuts;
    markLoaded(a, true);
    try {
      await new Promise<void>((resolve, reject) => {
        this.end = resolve;
        a.onended = () => resolve();
        a.onerror = () => resolve();
        a.src = url;
        this.play = () => {
          const n = ++this.tries;
          a.play().then(() => {
            if (k !== this.cuts) return;
            this.unhold();
            clipState(id, "start");
            clipStarted(id, a.duration ?? NaN, () => a.currentTime ?? 0);
          }, (err: unknown) => { if (n === this.tries) reject(err); });
        };
        this.play();
      });
      blocked = false;
    } catch (err) {
      if (k !== this.cuts) return false; // a pause() before the play started rejects it too: that is a stop, not a blocked browser
      if ((err as { name?: unknown } | null)?.name !== "NotAllowedError") {
        console.warn(`[voice] clip ${id} did not play:`, err);
        return false;
      }
      blocked = true; // the browser wants a click first
      this.d.onBlocked?.();
      return true;
    } finally {
      this.end = null;
      this.play = null;
      markLoaded(a, false);
      clipEnded(id);
      (this.d.revoke ?? URL.revokeObjectURL)(url);
    }
    return false;
  }
}

/** GET /api/voice/clip/:id with the page token; null when the clip is gone. Throws on any other refusal, so the clip is asked for once more. */
export async function fetchClip(id: string): Promise<Blob | null> {
  const once = async () => fetch(`${VOICE_API}/clip/${encodeURIComponent(id)}`, { cache: "no-store", headers: { "X-CM-Token": (getSession() ?? (await loadSession())).token ?? "" } });
  let res = await once();
  if (res.status === 403) { await loadSession(); res = await once(); }
  if (res.ok) return res.blob();
  if (res.status === 404) return null;
  throw new Error(`the server answered ${res.status} for the clip`);
}

/** The tab's one clip player, on its one opened element. */
let shared: ClipPlayer | null = null;
export const tabPlayer = (): ClipPlayer => (shared ??= new ClipPlayer({ audio: tabAudio(), fetchClip, onBlocked: () => window.dispatchEvent(new Event(PREF_EVENT)) }));

/** Plays one clip in this tab now (a preview or a test the owner clicked). */
export function playClipHere(id: string): void {
  noteInput();
  tabPlayer().enqueue(id);
}

/** A reply turn's first clip shows the toast; true for a clip without a turn. */
function firstOfTurn(turn: string | undefined): boolean {
  if (turn === undefined) return true;
  if (toasted.includes(turn)) return false;
  toasted.push(turn);
  if (toasted.length > TOASTED_MAX) toasted.shift();
  return true;
}

/** What the floating notice of a reply needs (components/reply.notice.tsx). */
export type VoiceToast = Pick<VoiceEvent, "id" | "text" | "managerId" | "elsewhere">;

/** What to do with one live event: the toast (once per reply turn) when the tab is visible, the sound when the switch is on or he asked for this answer. An `end` frame has no sound and no toast: it only closes its turn in the player. A `stop` frame (the owner cut
 *  the reply short, maybe in another tab) stops every player in this tab; the host already knows. A clip another page reads only shows its
 *  toast. */
export function onVoiceEvent(ev: VoiceEvent, d: { visible: boolean; enqueue: (c: QueuedClip) => void; toast: (t: VoiceToast) => void }): void {
  if (ev.type !== "voice" || typeof ev.id !== "string" || typeof ev.text !== "string") return;
  if (ev.stop) return void stopAllSpeech({ host: false });
  if (!ev.elsewhere) {
    noteClipText(ev); // the message it reads is marked once the clip plays, here or in a conversation
    if (claim?.(ev)) {
      if (ev.msgId !== undefined && asked?.ids.has(ev.msgId)) dropSpeechAsk(); // the conversation reads it
      return;
    }
  }
  const his = !ev.elsewhere && asked !== null && (ev.end ? ev.turn !== undefined && ev.turn === asked.turn : ev.msgId !== undefined && asked.ids.has(ev.msgId));
  if (his && !ev.end) asked!.turn = ev.turn;
  const sound = !ev.elsewhere && (browserVoiceOn() || his || wasCalled(ev.managerId)); // a page that cannot play yet keeps the clip for his next click
  if (ev.end) {
    if (sound) d.enqueue(ev);
    if (his && asked) { asked.ended = true; settleAsk(); }
    return;
  }
  if (!ev.again && d.visible && firstOfTurn(ev.turn)) d.toast({ id: ev.id, text: ev.text, managerId: ev.managerId, elsewhere: ev.elsewhere });
  if (sound) d.enqueue(ev);
}

/** `onSpeechKey`, but not while a new shortcut is being typed in: that Esc only ends the typing. */
export function onPageSpeechKey(e: KeyboardEvent): void { if (!isRecording()) onSpeechKey(e); }

/** Listens for the host's spoken updates for the whole app; returns the toast to show (null when none) and its close. */
export function useVoiceClips(): { toast: VoiceToast | null; close: () => void } {
  const socket = useManagersSocket();
  const [toast, setToast] = useState<VoiceToast | null>(null);
  const close = useCallback(() => setToast(null), []);
  useEffect(() => {
    const off = listenVoice(socket, setToast);
    window.addEventListener("keydown", onPageSpeechKey, true); // Space or Esc stops a spoken reply, in a conversation or not (T-877)
    return () => { off(); window.removeEventListener("keydown", onPageSpeechKey, true); shared?.dispose(); shared = null; };
  }, [socket]);
  return { toast, close };
}
