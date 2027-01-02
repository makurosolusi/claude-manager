import { useSyncExternalStore } from "react";
import { interruptKey } from "@/lib/conversation.bargein.ts";
import { lineWaits, subtitleStopped } from "@/lib/subtitle.store.ts";
import { stopVoiceReply } from "@/lib/voice.client.ts";

// Pause, go on and stop for everything this tab says. Pausing (T-1141) stays in this tab: `pauseSpeech` holds every player where it is.
// "Stop all speech now" (T-877): A tab can be speaking through more than one player: the conversation's AudioContext
// (conversation.play.ts), the app-wide clip player for spoken replies outside a conversation and the player of a clip the owner asked for
// (voice.browser.ts). Every interrupt (talking over a reply, Space or Esc, a tap on the companion, Stop on the message) goes through
// `stopAllSpeech`: each player stops what it plays and drops what it holds, and the host is told to stop making the rest of the reply
// and to tell the owner's other tabs to stop too (POST /api/voice/stop, the host's `voice.stop`).

/** One player in this tab. */
export interface SpeechPlayer {
  /** It plays (or is paused in) a clip, or holds one to play. */
  active(): boolean;
  /** Ends that now; true when something was stopped. `byHim`: he pressed for it here, the host did not ask. */
  stop(byHim: boolean): boolean;
  /** Holds the sentence where it is, and until `resume` starts nothing new; an idle player holds back what comes meanwhile. */
  pause(): void;
  /** Goes on from the same place, then with what waited. */
  resume(): void;
  paused(): boolean;
  /** The manager whose voice it is, when known. */
  who(): string | undefined;
  /** It listens for him talking over it, and pauses itself then. */
  hears?: true;
}

export interface Speech { state: "idle" | "speaking" | "paused"; managerId?: string; /** The computer it speaks on, when that is not this one. */ at?: string }

const IDLE: Speech = { state: "idle" };
const players = new Set<SpeechPlayer>();
const subs = new Set<() => void>();
let snap: Speech = IDLE;
let held = false; // the owner paused: every player holds back, also one with nothing to say yet
let lineHeld = false; // this page has no lease on the voice: another one may speak (voice.lease.page.ts)
let talkedOver = false; // he may be talking over the conversation's reply: the other players wait to see
let started = false; // what speaks now has had the line: only then does losing it show as paused
let wentOn: () => void = () => undefined;
let tell: () => Promise<unknown> = stopVoiceReply;

/** Runs `fn` on every player; one that fails is logged and the others still get it. */
function each(what: string, fn: (p: SpeechPlayer) => void): void {
  for (const p of [...players]) {
    try { fn(p); } catch (err) { console.warn(`voice: a player could not ${what}: ${err instanceof Error ? err.message : String(err)}`); }
  }
}

/** Something still holds `p` back. */
const waits = (p: SpeechPlayer): boolean => held || lineHeld || (talkedOver && !p.hears);
const release = (): void => each("go on", (p) => { if (!waits(p)) p.resume(); });

/** Adds a player; the returned function takes it out. */
export function addSpeechPlayer(p: SpeechPlayer): () => void {
  players.add(p);
  if (waits(p)) p.pause();
  return () => { players.delete(p); speechChanged(); };
}

/** Something in this tab is speaking now, or paused in it. */
export const speechActive = (): boolean => [...players].some((p) => p.active());

/** A player started, ended or paused: works out the tab's state again. With nothing left to go on with, a pause is over. */
export function speechChanged(): void {
  if (held && !speechActive()) { held = false; release(); }
  const on = [...players].filter((p) => p.active());
  const now = on.find((p) => !p.paused()) ?? on[0];
  if (!now) started = false;
  else if (!lineHeld) started = true;
  // Waiting for its first lease is a start, not a pause.
  const starting = lineHeld && !held && !started;
  const next: Speech = now ? { state: now.paused() && !starting ? "paused" : "speaking", managerId: now.who() } : IDLE;
  if (next.state === snap.state && next.managerId === snap.managerId) return;
  snap = next;
  subs.forEach((f) => f());
}

// The computer from which he watches this screen reads (server/voice.ears.page.ts): the same sign and buttons act on it from here.
let ears: Speech = IDLE;
let tellEars: (what: "pause" | "go") => boolean = () => false;
/** What that computer does now (null: nothing), and how to tell it to pause or go on (false: the line is down). */
export function setSpeechEars(next: { state: "speaking" | "paused"; name: string; managerId?: string } | null, tell: typeof tellEars = () => false): void {
  tellEars = tell;
  if (!next && ears === IDLE) return;
  ears = next ? { state: next.state, managerId: next.managerId, at: next.name } : IDLE;
  subs.forEach((f) => f());
}

/** What speaks for him: this tab, else the computer from which he watches this screen. */
export const getSpeech = (): Speech => (snap.state === "idle" ? ears : snap);
/** This tab's own voice only. */
export const ownSpeech = (): Speech => snap;
lineWaits(() => snap.state === "paused");
/** `f` runs when that state changes; returns the way to stop. */
export const onSpeechChange = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** What speaks or is paused, whose voice it is and where. */
export const useSpeech = (): Speech => useSyncExternalStore(onSpeechChange, getSpeech, getSpeech);
/** He paused it himself (it does not only wait for the lease). */
export const pausedByOwner = (): boolean => held;
/** `f` runs when he presses Go on. */
export const onGoOn = (f: () => void) => { wentOn = f; return () => { wentOn = () => undefined; }; };

/** Holds every voice in this tab where it is; a newer answer waits too. False when nothing spoke. */
export function pauseSpeech(): boolean {
  if (getSpeech() === ears) return ears.state === "speaking" && tellEars("pause");
  if (snap.state !== "speaking") return false;
  held = true;
  each("pause", (p) => p.pause());
  speechChanged();
  return true;
}

/** Goes on from the same place (without a lease: once it has one). False when nothing was paused. */
export function resumeSpeech(): boolean {
  if (getSpeech() === ears) return ears.state === "paused" && tellEars("go");
  if (snap.state !== "paused") return false;
  held = false;
  wentOn();
  if (!lineHeld) goOn();
  return true;
}

function goOn(): void {
  release();
  speechChanged();
}

/** A voice over the conversation's reply: "wait" pauses every other player where it is, until it was nothing of his ("go on") or his words
 *  ("stop"). The host is not told here. */
export function whileHeTalks(step: "wait" | "go on" | "stop"): void {
  if (step !== "wait" && !talkedOver) return;
  talkedOver = step === "wait";
  if (step !== "go on") each(step, (p) => { if (!p.hears) (step === "wait" ? p.pause() : p.stop(true)); });
  goOn();
}

/** No lease: what speaks falls silent where it is and nothing starts. With one it goes on, unless he paused it himself. */
export function holdForLine(on: boolean): void {
  if (on === lineHeld) return;
  lineHeld = on;
  if (held) return;
  if (!on) return goOn();
  each("pause", (p) => p.pause());
  speechChanged();
}

/**
 * Stops every player in this tab at once; true when anything was speaking. `cut`: the caller already stopped its own reply (talking
 * over it), so the host is told even when nothing else played. `host: false`: the host asked for this stop; it is not told back.
 */
export function stopAllSpeech(o: { cut?: boolean; host?: boolean } = {}): boolean {
  let any = o.cut === true || (o.host !== false && ears !== IDLE); // the host silences the other computer
  each("stop", (p) => { if (p.stop(o.host !== false)) any = true; });
  speechChanged();
  subtitleStopped(any);
  if (!any) return false;
  if (o.host !== false) tell().catch((err: unknown) => console.warn(`voice: the host was not told to stop the reply: ${err instanceof Error ? err.message : String(err)}`));
  return true;
}

/** The companion's own controls (conversation.app.ts COMPANION_ATTR): Esc there is the companion's (close its menu, else stop speech). */
const COMPANION = "[data-companion]";

let elsewhere = false; // another page of his speaks (the dashboard server says so)
export function setSpeechElsewhere(on: boolean): void { elsewhere = on; }

/** Stops every voice of his, also the one in another page. */
export const stopEverywhere = (): boolean => stopAllSpeech({ cut: elsewhere });

/** Space or Esc while something speaks, here or in another page (outside a text field), stops it; an earlier handler that took the key
 *  (preventDefault) wins. */
export function onSpeechKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || !(elsewhere || speechActive()) || !interruptKey(e, e.target)) return;
  if (e.key === "Escape" && (e.target as { closest?: (s: string) => unknown } | null)?.closest?.(COMPANION)) return;
  e.preventDefault();
  e.stopPropagation();
  stopEverywhere();
}

/** Test hook: the host call, and a clean slate. */
export function resetSpeechStop(t: () => Promise<unknown> = async () => undefined): void {
  players.clear();
  held = lineHeld = talkedOver = started = false;
  elsewhere = false;
  wentOn = () => undefined;
  snap = ears = IDLE;
  tell = t;
}
