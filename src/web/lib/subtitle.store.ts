import { useSyncExternalStore } from "react";
import { estimateDuration, wordTimes, type WordTime } from "@/lib/subtitle.timing.ts";

// The spoken reply as subtitles (T-848): the clip playing now and the sentence before it, for the bar over the composer. Each live clip
// frame carries the text it reads (already cleaned and masked by the host); the player says when a clip starts (with its length and a
// clock of seconds into it) and when it ends. A newer turn's first clip replaces the older turn's lines at once.

export interface ClipText { id: string; text: string; managerId?: string; turn?: string; end?: boolean }
export interface SubtitleLine { id: string; text: string; managerId?: string; turn?: string; times: WordTime[]; clock: (() => number) | null }
export interface SubtitleState { cur: SubtitleLine | null; prev: string | null; hidden: boolean }

/** How long the last sentence stays up after its clip ended with nothing after it. */
export const LINGER_MS = 6000;
/** How long the sentence of a reply stopped for good stays: the Stop button beside it must not vanish between press and release. */
export const STOPPED_MS = 500;
/** A clip that ends this close (s) to its length ended by itself. */
const END_SLACK_S = 0.3;
/** Clip texts remembered until their clip plays. */
const TEXTS_MAX = 32;
export const SUBTITLES_KEY = "cm.voice.subtitles";
export const SUBTITLES_EVENT = "cm-voice-subtitles-pref";

const texts = new Map<string, ClipText>();
const subs = new Set<() => void>();
let state: SubtitleState = { cur: null, prev: null, hidden: false };
let linger: ReturnType<typeof setTimeout> | null = null;
let length = 0; // of the clip shown, in seconds
let cut = false; // it ended before its end: paused or stopped
let stopped: string | null = null; // the clip whose reply was stopped for good

const set = (next: Partial<SubtitleState>) => { state = { ...state, ...next }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const stopLinger = () => { if (linger) clearTimeout(linger); linger = null; };
/** Takes the line away after `ms`. */
const leaveIn = (ms: number) => { stopLinger(); linger = setTimeout(() => { linger = null; set({ cur: null, prev: null }); }, ms); };

export const getSubtitle = (): SubtitleState => state;
export const useSubtitle = (): SubtitleState => useSyncExternalStore(subscribe, getSubtitle, getSubtitle);

/** Remembers what a live clip frame will say (end frames and empty texts say nothing). */
export function noteClipText(c: ClipText): void {
  if (c.end || !c.text.trim()) return;
  texts.set(c.id, { id: c.id, text: c.text, managerId: c.managerId, turn: c.turn });
  if (texts.size > TEXTS_MAX) texts.delete(texts.keys().next().value!);
}

/** A clip began to play; `duration` in seconds (not finite when the audio does not say), `clock` = seconds into it. */
export function clipStarted(id: string, duration: number, clock: () => number): void {
  const c = texts.get(id);
  if (!c) return; // a preview or a test clip: no subtitle
  texts.delete(id);
  stopLinger();
  const len = Number.isFinite(duration) && duration > 0 ? duration : estimateDuration(c.text);
  length = len;
  cut = false;
  stopped = null;
  const old = state.cur;
  const sameTurn = !!old && old.turn !== undefined && old.turn === c.turn && old.managerId === c.managerId;
  set({ cur: { ...c, times: wordTimes(c.text, len), clock }, prev: sameTurn ? old.text : null });
}

/** The clip stopped (ended, cut short or failed): its sentence stays a moment, with no word lit. */
export function clipEnded(id: string): void {
  if (state.cur?.id !== id || stopped === id) return;
  if (state.cur.clock) cut = state.cur.clock() < length - END_SLACK_S;
  set({ cur: { ...state.cur, clock: null } });
  leaveIn(LINGER_MS);
}

/** All speech was told to stop, and `any` did: the line of a reply cut by it, or paused before, goes soon. The line of a reply that ended by itself keeps its time. */
export function subtitleStopped(any: boolean): void {
  if (!state.cur || stopped === state.cur.id || !(any || cut)) return;
  stopped = state.cur.id;
  if (state.cur.clock) set({ cur: { ...state.cur, clock: null } });
  leaveIn(STOPPED_MS);
}

/** ✕ on the bar: hidden until this conversation ends or another starts. */
export const hideSubtitles = (): void => set({ hidden: true });
export const showSubtitlesAgain = (): void => { if (state.hidden) set({ hidden: false }); };

/** The per-browser Subtitles setting: on unless turned off here. */
export function subtitlesOn(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(SUBTITLES_KEY) !== "off"; } catch { return true; } // storage off (private mode): the default
}
export function setSubtitlesOn(on: boolean, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(SUBTITLES_KEY, on ? "on" : "off"); } catch { /* storage blocked: the choice holds for this page view only */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SUBTITLES_EVENT));
}

/** Test hook. */
export function resetSubtitles(): void { stopLinger(); texts.clear(); length = 0; cut = false; stopped = null; state = { cur: null, prev: null, hidden: false }; }
