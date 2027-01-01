import { useSyncExternalStore } from "react";
import { estimateDuration, wordTimes, type WordTime } from "@/lib/subtitle.timing.ts";

// The sentence being read aloud (T-848) and the message it is in, for the mark on that message. Each live clip frame carries the text it
// reads (already cleaned and masked by the host); the player says when a clip starts (with its length and a clock of seconds into it) and
// when it ends. A newer turn's first clip replaces the older turn's line at once.

/** `msgId`: the message of the chat this clip reads; missing from an older host. */
export interface ClipText { id: string; text: string; managerId?: string; msgId?: string; turn?: string; end?: boolean }
export interface SubtitleLine { id: string; text: string; managerId?: string; msgId?: string; turn?: string; times: WordTime[]; clock: (() => number) | null }
export interface SubtitleState { cur: SubtitleLine | null }

/** How long the last sentence stays up after its clip ended, while more of the reply may come. */
export const LINGER_MS = 6000;
/** How long it stays once the reply is over or stopped for good: the Stop button beside it must not vanish between press and release. */
export const STOPPED_MS = 500;
/** A clip that ends this close (s) to its length ended by itself. */
const END_SLACK_S = 0.3;
/** Turns remembered: known to have no more clips, or in which order they came. */
const TURNS_MAX = 32;

// Every clip text waits for its clip, however many are announced ahead: a long answer keeps its mark to the end.
const texts = new Map<string, ClipText>();
const closed = new Set<string>();
const ages = new Map<string, number>(); // turn -> its place in the order of arrival
let turnsSeen = 0;
const subs = new Set<() => void>();
let state: SubtitleState = { cur: null };
let linger: ReturnType<typeof setTimeout> | null = null;
let length = 0; // of the clip shown, in seconds
let cut = false; // it ended before its end: paused or stopped
let stopped: string | null = null; // the clip whose reply was stopped for good
let waits: () => boolean = () => false;

const set = (next: SubtitleState) => { state = next; subs.forEach((f) => f()); };
/** `f` runs when the sentence changes, its clip ends or it goes. */
export const onSubtitle = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const stopLinger = () => { if (linger) clearTimeout(linger); linger = null; };
/** Takes the line away after `ms`; not while the speech is paused. */
const leaveIn = (ms: number) => { stopLinger(); linger = setTimeout(() => { linger = null; if (waits()) leaveIn(ms); else set({ cur: null }); }, ms); };
const keepSmall = (m: { size: number; delete(k: string): boolean; keys(): Iterator<string> }) => { if (m.size > TURNS_MAX) m.delete(m.keys().next().value!); };
const ageOf = (turn: string | undefined): number | undefined => (turn === undefined ? undefined : ages.get(turn));
/** A turn newer than theirs is being read: the clips of the older ones will not play. */
const dropOlder = (turn: string | undefined): void => {
  const age = ageOf(turn);
  if (age === undefined) return;
  for (const [id, t] of texts) if ((ageOf(t.turn) ?? age) < age) texts.delete(id);
};
/** Nothing of this turn is left to read. */
const isOver = (turn: string | undefined) => turn !== undefined && closed.has(turn) && ![...texts.values()].some((t) => t.turn === turn);

export const getSubtitle = (): SubtitleState => state;
export const useSubtitle = (): SubtitleState => useSyncExternalStore(onSubtitle, getSubtitle, getSubtitle);
/** He stopped the reply whose sentence was shown last; it did not end by itself. */
export const lineStopped = (): boolean => stopped !== null;
/** `f` says whether the speech is paused, so the line waits with it. */
export const lineWaits = (f: () => boolean): void => { waits = f; };

/** Remembers what a live clip frame will say; an end frame closes its turn, and empty texts say nothing. */
export function noteClipText(c: ClipText): void {
  if (c.end && c.turn !== undefined) {
    closed.add(c.turn);
    keepSmall(closed);
    if (state.cur?.turn === c.turn && !state.cur.clock && isOver(c.turn)) leaveIn(STOPPED_MS);
  }
  if (c.end || !c.text.trim()) return;
  texts.set(c.id, { id: c.id, text: c.text, managerId: c.managerId, msgId: c.msgId, turn: c.turn });
  if (c.turn !== undefined && !ages.has(c.turn)) { ages.set(c.turn, ++turnsSeen); keepSmall(ages); }
}

/** A clip began to play; `duration` in seconds (not finite when the audio does not say), `clock` = seconds into it. */
export function clipStarted(id: string, duration: number, clock: () => number): void {
  const c = texts.get(id);
  if (!c) return; // a preview or a test clip: no message
  texts.delete(id);
  dropOlder(c.turn);
  stopLinger();
  const len = Number.isFinite(duration) && duration > 0 ? duration : estimateDuration(c.text);
  length = len;
  cut = false;
  stopped = null;
  set({ cur: { ...c, times: wordTimes(c.text, len), clock } });
}

/** The clip stopped (ended, cut short or failed): its sentence stays a moment, with no word lit. */
export function clipEnded(id: string): void {
  if (state.cur?.id !== id || stopped === id) return;
  if (state.cur.clock) cut = state.cur.clock() < length - END_SLACK_S;
  set({ cur: { ...state.cur, clock: null } });
  leaveIn(isOver(state.cur!.turn) ? STOPPED_MS : LINGER_MS);
}

/** All speech was told to stop, and `any` did: the line of a reply cut by it, or paused before, goes soon. The line of a reply that ended by itself keeps its time. */
export function subtitleStopped(any: boolean): void {
  if (any) texts.clear(); // what was stopped never plays
  if (!state.cur || stopped === state.cur.id || !(any || cut)) return;
  stopped = state.cur.id;
  if (state.cur.clock) set({ cur: { ...state.cur, clock: null } });
  leaveIn(STOPPED_MS);
}

/** The message clip `id` reads, found on the page for a host that does not say it. */
export function placeLine(id: string, msgId: string): void {
  if (state.cur?.id === id && state.cur.msgId === undefined) set({ cur: { ...state.cur, msgId } });
}

/** Test hook. */
export function resetSubtitles(): void { stopLinger(); texts.clear(); closed.clear(); ages.clear(); turnsSeen = 0; length = 0; cut = false; stopped = null; state = { cur: null }; }
