import { useCallback, useEffect, useState } from "react";
import { VOICE_LINE_MS } from "../../server/managers.types.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { getSession, loadSession } from "./api.write.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";
import { clipQueued, clipState, endTalkClips, forgetClips, isQueued, onClipState, resetGiven, takeClip } from "./voice.given.ts";
import { ClipQueue, SEQ_WAIT_MS, type QueuedClip } from "./voice.queue.ts";
import { addSpeechPlayer, getSpeech, holdForLine, onSpeechChange, onSpeechKey, pausedByOwner, setSpeechElsewhere, speechChanged, stopAllSpeech } from "./voice.stop.ts";
import { clipEnded, clipStarted, noteClipText, showSubtitlesAgain } from "./subtitle.store.ts";
import { atNextGesture, markLoaded, onTabAudioOpen, resetTabAudio, tabAudio, tabAudioOpen } from "./voice.unlock.ts";

// Manager voice in this browser: the per-browser switch, the audio unlock and the clip player. The host announces a spoken update with a live
// event `{ type: "voice", id, text, at }` (the type is defined here; the server frame that carries it is wired later). The clip itself is fetched
// with the page token (an <audio> src cannot send it) and played one at a time through one shared Audio element.

/** `managerId`: whose reply this clip reads out (a newer host only). A streamed reply tags each clip with its `turn` and `seq` and closes the
 *  turn with an `end` frame (empty text, an id that is not a clip). `elsewhere`: another page reads it aloud; `again`: another page was
 *  reading it and this one goes on, so its toast was shown. */
export interface VoiceEvent { type: "voice"; id: string; text: string; at: number; managerId?: string; turn?: string; seq?: number; end?: boolean; stop?: boolean; elsewhere?: boolean; again?: boolean }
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
  if (!on) dropHeld();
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
/** Sound is wanted here: the switch is on, or a conversation is taking clips. */
const soundOn = (): boolean => browserVoiceOn() || claim !== null;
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
  unlocked = false; blocked = false; claim = null; toasted.length = 0; holding.clear();
  shared?.dispose(); shared = null;
  resetTabAudio();
  resetGiven();
}

/** Sets (or with null drops) the conversation's claim; tells the host at once, so spoken replies are routed to this tab. */
export function claimClips(fn: ((ev: VoiceEvent) => boolean) | null): void {
  claim = fn;
  if (!fn) setTimeout(endTalkClips, 0); // not at once: a page that is closing leaves them for the next page to read
  showSubtitlesAgain(); // a conversation started or ended: a bar hidden with its ✕ comes back
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PREF_EVENT));
}

/** The minimal slice of an Audio element the player needs. */
export interface AudioLike { src: string; onended: ((e: Event) => unknown) | null; onerror: ((e: Event | string) => unknown) | null; play(): Promise<void>; pause?(): void; currentTime?: number; duration?: number }
export interface PlayerDeps { audio: AudioLike; fetchClip: (id: string) => Promise<Blob | null>; makeUrl?: (b: Blob) => string; revoke?: (u: string) => void; onBlocked?: () => void }

/** Plays clips one at a time in turn order (`ClipQueue`), fetching the next while one plays; a clip that is gone (404) or unreadable is
 *  skipped, one the browser refuses without a click stays first in line until the next gesture.
 *  Every player is one of the tab's speech players (voice.stop.ts): `stopAllSpeech` stops it with the others. */
export class ClipPlayer {
  private readonly q = new ClipQueue();
  private busy = false;
  private ahead: { id: string; blob: Promise<Blob | null> } | null = null;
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
    this.ahead = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.endGap();
    this.quiet();
    this.play = null;
    this.end?.();
    this.release();
    for (const id of this.owners.keys()) clipState(id, "end");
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
    if (this.busy) { if (!clip.end) this.live = true; this.ahead ??= this.load(); }
    else void this.drain();
    speechChanged();
  }
  private load(): { id: string; blob: Promise<Blob | null> } | null {
    const id = this.q.next(Date.now());
    return id === null ? null : { id, blob: this.d.fetchClip(id).catch(() => null) };
  }
  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    try {
      for (let cur = this.ahead ?? this.load(); cur; cur = this.ahead ?? this.load()) {
        this.ahead = null;
        this.live = true;
        const k = this.cuts;
        if (this.owner === undefined) this.owner = this.owners.get(cur.id);
        const blob = await cur.blob;
        while (this.held && k === this.cuts) await new Promise<void>((r) => { this.go = r; });
        if (k !== this.cuts || this.q.stale(cur.id)) continue; // stopped meanwhile, or fetched ahead but a newer turn came since
        this.ahead ??= this.load(); // fetched while this one plays
        this.owner = this.owners.get(cur.id);
        speechChanged();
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
        while (this.held && k === this.cuts) await new Promise<void>((r) => { this.go = r; });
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

/** GET /api/voice/clip/:id with the page token; null when the clip is gone. */
export async function fetchClip(id: string): Promise<Blob | null> {
  const once = async () => fetch(`${VOICE_API}/clip/${encodeURIComponent(id)}`, { cache: "no-store", headers: { "X-CM-Token": (getSession() ?? (await loadSession())).token ?? "" } });
  let res = await once();
  if (res.status === 403) { await loadSession(); res = await once(); }
  return res.ok ? res.blob() : null;
}

/** The tab's one clip player, on its one opened element. */
let shared: ClipPlayer | null = null;
const tabPlayer = (): ClipPlayer => (shared ??= new ClipPlayer({ audio: tabAudio(), fetchClip, onBlocked: () => window.dispatchEvent(new Event(PREF_EVENT)) }));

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

/** What to do with one live event: the toast (once per reply turn) when the tab is visible, the sound when the switch is on and the tab is
 *  visible or unlocked. An `end` frame has no sound and no toast: it only closes its turn in the player. A `stop` frame (the owner cut
 *  the reply short, maybe in another tab) stops every player in this tab; the host already knows. A clip another page reads only shows its
 *  toast. */
export function onVoiceEvent(ev: VoiceEvent, d: { visible: boolean; enqueue: (c: QueuedClip) => void; toast: (t: { id: string; text: string }) => void }): void {
  if (ev.type !== "voice" || typeof ev.id !== "string" || typeof ev.text !== "string") return;
  if (ev.stop) return void stopAllSpeech({ host: false });
  if (!ev.elsewhere) {
    noteClipText(ev); // the subtitle bar shows it once the clip plays, here or in a conversation
    if (claim?.(ev)) return;
  }
  const sound = !ev.elsewhere && browserVoiceOn() && (d.visible || audioUnlocked());
  if (ev.end) { if (sound) d.enqueue(ev); return; }
  if (!ev.again && d.visible && firstOfTurn(ev.turn)) d.toast({ id: ev.id, text: ev.text });
  if (sound) d.enqueue(ev);
}

type VoiceLine = Pick<ManagersSocket, "on" | "up" | "sendVoice">;
let line: VoiceLine | null = null;
let inputAt: number | null = null; // his last click or key here

/** Whether he paused here and a player is active, as last told. */
let told = { paused: false, reading: false };

/** Tells the dashboard server what this page can do and is doing, so it picks the page that reads the next reply (server/voice.relay.ts). */
export function tellPage(input = false): void {
  if (input) inputAt = Date.now();
  report(input);
}
function report(input: boolean): void {
  told = { paused: pausedByOwner(), reading: getSpeech().state !== "idle" };
  line?.sendVoice({ type: "vpage", audio: audioReady(), visible: document.visibilityState === "visible", input, ...(input ? { ago: Date.now() - inputAt! } : {}), talk: claim !== null, on: soundOn(), ...told });
}

/** A player started, ended or paused; pausing is his own hand on this page. */
function speechTold(): void {
  const paused = pausedByOwner();
  if (paused !== told.paused || (getSpeech().state !== "idle") !== told.reading) tellPage(paused && !told.paused);
}

/** Plays the clips the dashboard server gives this page and tells it how far each is; returns what ends that. With the line down for
 *  `holdMs` this page falls silent; it goes on when the server answers its first report on the new line (`vplaying`), or drops all (`vdrop`). */
export function listenVoice(socket: VoiceLine, toast: (t: { id: string; text: string }) => void, holdMs: number = VOICE_LINE_MS.hold): () => void {
  line = socket;
  onClipState((f) => socket.sendVoice(f));
  let down: ReturnType<typeof setTimeout> | undefined;
  const back = () => { clearTimeout(down); report(inputAt !== null); };
  const gone = () => { setSpeechElsewhere(false); clearTimeout(down); down = setTimeout(() => holdForLine(true), holdMs); };
  const offs = [
    onSpeechChange(speechTold),
    () => { clearTimeout(down); holdForLine(false); },
    socket.on("voice", (ev: VoiceEvent) => {
      const mine = !ev.elsewhere && !ev.end;
      if (mine && !takeClip(ev.id)) return;
      if (ev.stop) forgetClips();
      onVoiceEvent(ev, { visible: document.visibilityState === "visible", enqueue: (c) => tabPlayer().enqueue(c), toast });
      if (mine && !isQueued(ev.id)) clipState(ev.id, "end"); // switched off here, or of a reply a newer one replaced
    }),
    socket.on("vdrop", () => { forgetClips(); stopAllSpeech({ host: false }); }),
    socket.on("vplaying", (f: { on: boolean }) => { setSpeechElsewhere(f.on); holdForLine(false); }),
    socket.on("connection", (f: { up: boolean }) => (f.up ? back() : gone())),
  ];
  if (socket.up) back();
  return () => { for (const off of offs) off(); line = null; };
}

/** Listens for the host's spoken updates for the whole app; returns the toast to show (null when none) and its close. */
export function useVoiceClips(): { toast: { id: string; text: string } | null; close: () => void } {
  const socket = useManagersSocket();
  const [toast, setToast] = useState<{ id: string; text: string } | null>(null);
  const close = useCallback(() => setToast(null), []);
  useEffect(() => {
    const off = listenVoice(socket, setToast);
    window.addEventListener("keydown", onSpeechKey, true); // Space or Esc stops a spoken reply, in a conversation or not (T-877)
    return () => { off(); window.removeEventListener("keydown", onSpeechKey, true); shared?.dispose(); shared = null; };
  }, [socket]);
  return { toast, close };
}
