import { looksComplete, soundsOpen } from "@/lib/conversation.endpoint.ts";
import { CONV, createVad, phantomThanks, type Hear, type Vad } from "@/lib/conversation.vad.ts";
import type { CueName } from "@/lib/cue.sets.ts";
import { createRing, FRAME_MS } from "@/lib/wake.ears.ts";
import { afterGreeting, callIn, onlyStop, withoutCall, type Call, type CallName } from "@/lib/wake.words.ts";

// The call "hai manager" (T-2760): what is heard, step by step. It waits for speech, has short pieces of it written down and looks for
// the call; after one it records his sentence and sends it. Times are counted in frames of sound: a hidden tab's timers are slowed down,
// its sound is not. One listener lives as long as one open microphone.

export const WAKE = {
  /** Sound kept from before the speech began. */
  PRE_MS: 500,
  /** The longest piece that is looked through for a call. */
  PIECE_MS: 2400,
  /** A pause this long ends a piece. */
  PAUSE_MS: 400,
  /** While speech goes on, a piece this often; after any other pause not sooner than GAP_MS after the last. */
  EVERY_MS: 1500,
  GAP_MS: 1000,
  /** After this much quiet the first speech asks the recogniser to get ready. */
  READY_MS: 30_000,
  /** The reading's own voice may still be in the room this long after its clip. */
  OWN_MS: 400,
  /** Only the call was said: this much quiet before the greeting, and how much longer it may take to come. */
  GREET_AFTER_MS: 1200,
  GREET_WAIT_MS: 1000,
  GREET_MAX_MS: 6000,
  /** Then he has this long to begin. */
  BEGIN_MS: 8000,
  /** A pause this long asks whether the sentence sounds finished. */
  HINT_MS: 500,
  /** The pause that ends one whose last word could end it. After "dan", "untuk", "buka" he is still thinking: the long pause counts. */
  PAUSED_MS: 2000,
  /** The longest sentence. */
  TURN_MS: 60_000,
  /** This many failed checks in a row are worth a note. */
  MISSES: 3,
} as const;

/** A call that was written down wrong the second time has no more words than this. */
const CALL_WORDS = 3;

/** How long a pause after these words ends the sentence. */
const pauseAfter = (text: string): number => (looksComplete(text) ? CONV.QUICK_SILENCE_MS : soundsOpen(text) ? CONV.END_SILENCE_MS : WAKE.PAUSED_MS);

/** What the recogniser made of a piece ("" = no speech in it), or why it could not. */
export type Written = { text: string } | { error: string };

/** `text`: what it says; `play` ends with the sound. */
export interface Greeting { text: string; play: () => Promise<void> }

export interface ListenerDeps {
  /** The managers he may call by name, the likeliest first. */
  names: () => CallName[];
  /** Who "manager" is now; null: nobody. */
  target: () => string | null;
  /** Writes sound down, and never rejects; `check`: only a look for the call, not his words. */
  write: (pcm: Float32Array, check: boolean) => Promise<Written>;
  /** He began to speak after a quiet time. */
  ready: () => void;
  tone: (name: CueName) => void;
  /** Ends what is read aloud. */
  stopSpeech: () => void;
  /** What is read aloud now has a call in its own words. */
  readsCall: () => boolean;
  /** Fetches the spoken greeting; null: there is none. */
  greeting: () => Promise<Greeting | null>;
  /** Sends his words: true when they arrived, false when they did not or are late. What goes wrong is told there. */
  send: (managerId: string, text: string) => Promise<boolean>;
  /** `to`: the manager his call is for. */
  onState: (s: "waiting" | "called" | "writing" | "sending", to?: string) => void;
  /** The checks fail again and again (why), or work again (null). */
  onTrouble: (why: string | null) => void;
  /** His sentence was lost: nobody to send it to (null), or it could not be written down (why). */
  onLost: (why: string | null) => void;
}

/** Sound to look through, in frame numbers; `anywhere`: it may begin in the middle of a talk. `fresh`: it begins where a speech
 *  began. `spoke`: its last speech. */
interface Piece { from: number; to: number; anywhere: boolean; fresh: boolean; spoke: number }
/** One call and what follows it. `own`: the greeting, which the microphone may have heard in what came before frame `to`. */
interface Turn { id: string; /** The call was all that was heard. */ bare: boolean; greeted: boolean; own: { text: string; to: number } | null }
type Phase =
  | { at: "waiting"; vad: Vad; /** First frame of this speech. */ from: number | null; due: number }
  | { at: "begin"; turn: Turn; vad: Vad; /** Its words so far began here; null: after the greeting. */ from: number | null; quietFrom: number; askedAt: number; greet: Greeting | null | undefined; /** The end of his time to begin; null before the greeting. */ till: number | null }
  | { at: "greeting"; turn: Turn; /** He may already speak from here on. */ from: number; text: string; till: number }
  | { at: "sentence"; turn: Turn; vad: Vad; from: number; /** The pause (its first frame) that was asked about, and how long it must last after those words (ms). */ asked: number; endMs: number }
  | { at: "busy" }
  | { at: "off" };

const frames = (ms: number): number => Math.round(ms / FRAME_MS);

export function createListener(d: ListenerDeps) {
  const ring = createRing();
  let n = 0; // frames so far; the time is n * FRAME_MS
  let floor: number | null = null;
  let want: Piece | null = null; // the next piece to look through
  let running: Piece | null = null;
  let checkedAt = -Infinity, checkedTo = 0; // when the last check began, and up to where it looked
  let spokeAt = -Infinity; // the last speech
  let deafTo = 0; // pieces reach back to here at most: before it the reading itself was heard
  let misses = 0;
  let leaving = false; // the microphone is gone; the sentence that is being written down is the last thing to do
  let phase: Phase = { at: "off" };

  const ms = (k: number): number => k * FRAME_MS;
  /** The frame of a time the detector gave. */
  const at = (t: number): number => Math.round(t / FRAME_MS);

  const end = () => { phase = { at: "off" }; ring.forget(Infinity); };
  const listen = () => { phase = { at: "waiting", vad: createVad(ms(n), floor), from: null, due: Infinity }; };
  const wait = () => {
    if (leaving) return end();
    want = null;
    checkedTo = n;
    listen();
    d.onState("waiting");
  };
  const close = () => { d.tone("pause"); wait(); };

  /** The next piece is what was heard last, with one that still waits if there is room. `whole`: `from` is where this speech began. */
  const piece = (from: number, spoke: number, whole: boolean): void => {
    const first = Math.max(0, deafTo, n - frames(WAKE.PIECE_MS), Math.min(from, want?.from ?? from));
    const fresh = want && first === want.from ? want.fresh : whole && first === from;
    want = { from: first, to: n, anywhere: !whole || want !== null || first > from, fresh, spoke };
  };

  async function check(p: Piece): Promise<void> {
    running = p;
    checkedAt = n;
    checkedTo = p.to;
    const r = await d.write(ring.cut(p.from, p.to), true);
    running = null;
    if (phase.at !== "waiting") return;
    if ("error" in r) {
      if (++misses >= WAKE.MISSES) d.onTrouble(r.error);
      return;
    }
    if (misses >= WAKE.MISSES) d.onTrouble(null);
    misses = 0;
    const call = callIn(r.text, d.names(), p.anywhere, p.fresh);
    if (call) called(p, call);
  }

  function called(p: Piece, call: Call): void {
    if (phase.at === "waiting") floor = phase.vad.floor();
    want = null;
    const id = call.id ?? d.target();
    if (id === null) { d.stopSpeech(); d.onLost(null); return wait(); }
    const turn: Turn = { id, bare: !call.rest, greeted: false, own: null };
    d.onState("called", id);
    d.stopSpeech();
    d.tone("turn");
    if (turn.bare) begin(turn, p.to, p.from, p.spoke);
    else sentence(turn, p.from, p.from);
  }

  /** He may begin (or go on) now: what came since frame `since` counts. */
  function begin(turn: Turn, since: number, from: number, quietFrom: number): void {
    const b: Phase = { at: "begin", turn, vad: createVad(ms(since), floor), from, quietFrom, askedAt: n, greet: undefined, till: null };
    phase = b;
    d.greeting().then((g) => { b.greet = g; }, (err: unknown) => { b.greet = null; console.warn("[wake] no spoken greeting", err); });
    for (let k = since; k < n && phase === b; k++) began(b, ring.hear(k), k + 1);
  }
  function began(b: Phase & { at: "begin" }, h: Hear | undefined, k: number): void {
    if (!h) return;
    if (b.vad.feed(h, ms(k)) === "speech") {
      const spoke = at(b.vad.segments()[0]!.from);
      return sentence(b.turn, b.from ?? Math.max(0, spoke - frames(WAKE.PRE_MS)), spoke);
    }
    if (b.till !== null) { if (k >= b.till) close(); return; }
    const may = b.quietFrom + frames(WAKE.GREET_AFTER_MS);
    if (k < may) return;
    if (b.greet) return greet(b.turn, b.greet);
    if (b.greet === undefined && k < Math.max(may, b.askedAt) + frames(WAKE.GREET_WAIT_MS)) return;
    b.turn.greeted = true; // the tone was all
    b.from = null;
    b.till = k + frames(WAKE.BEGIN_MS);
  }
  function greet(turn: Turn, g: Greeting): void {
    turn.greeted = true;
    const p: Phase = { at: "greeting", turn, from: Math.max(0, n - frames(WAKE.PRE_MS)), text: g.text, till: n + frames(WAKE.GREET_MAX_MS) };
    phase = p;
    const over = () => { p.till = Math.min(p.till, n + frames(WAKE.OWN_MS)); };
    g.play().then(over, (err: unknown) => { console.warn("[wake] the greeting did not play", err); over(); });
  }

  /** After the greeting: his turn without a call, until frame `till`. What was heard since frame `since` counts. */
  function yours(turn: Turn, since: number, till: number): void {
    const b: Phase = { at: "begin", turn, vad: createVad(ms(since), floor), from: null, quietFrom: n, askedAt: n, greet: null, till };
    phase = b;
    for (let k = since; k < n && phase === b; k++) began(b, ring.hear(k), k + 1);
  }

  /** His words, from frame `from` on; speech is known to have begun at `spoke`. */
  function sentence(turn: Turn, from: number, spoke: number): void {
    const s: Phase = { at: "sentence", turn, vad: createVad(ms(from), floor, ms(spoke), 0), from, asked: -1, endMs: CONV.END_SILENCE_MS };
    phase = s;
    for (let k = from; k < n && phase === s; k++) hearWords(s, ring.hear(k), k + 1);
  }
  function hearWords(s: Phase & { at: "sentence" }, h: Hear | undefined, k: number): void {
    if (!h) return;
    const r = s.vad.feed(h, ms(k), s.endMs);
    const quiet = s.vad.quiet(ms(k)) ?? 0;
    const spoke = k - at(quiet);
    if (spoke !== s.asked) s.endMs = CONV.END_SILENCE_MS; // he went on
    if (r !== "speech" || ms(k - s.from) >= WAKE.TURN_MS) return void finish(s, spoke);
    if (quiet < WAKE.HINT_MS || spoke === s.asked || k < n) return; // what is replayed asks nothing
    s.asked = spoke;
    d.write(ring.cut(Math.max(s.from, k - frames(WAKE.PIECE_MS)), k), true).then(
      (w) => { if (phase === s && s.asked === spoke && "text" in w) s.endMs = pauseAfter(w.text); },
      (err: unknown) => console.warn("[wake] whether the sentence is finished is not known; the longer pause ends it", err));
  }

  async function finish(s: Phase & { at: "sentence" }, spoke: number): Promise<void> {
    const { turn } = s;
    const busy: Phase = { at: "busy" };
    phase = busy;
    floor = s.vad.floor();
    d.onState("writing", turn.id);
    const pcm = ring.cut(s.from, spoke + frames(CONV.TRIM_PAD_MS));
    const since = n; // he may go on while this is written down
    ring.forget(since);
    const w = await d.write(pcm, false);
    if (phase !== busy) return;
    if ("error" in w) { d.onLost(w.error); return wait(); }
    const own = turn.own && s.from < turn.own.to ? turn.own : null;
    turn.own = null;
    const text = own ? afterGreeting(w.text, own.text).trim() : w.text.trim();
    const call = callIn(text, d.names(), !turn.greeted, true); // that a call stands there is known
    const words = call ? call.rest : turn.greeted ? text : turn.bare && text.split(/\s+/).length <= CALL_WORDS && !onlyStop(text) ? "" : withoutCall(text, d.names());
    if (!words) {
      if (leaving || (turn.greeted && !own)) return close();
      d.onState("called", turn.id);
      return own ? yours(turn, since, own.to + frames(WAKE.BEGIN_MS)) : begin(turn, since, since, spoke);
    }
    if (onlyStop(words) || phantomThanks(words, s.vad.clear())) return close();
    const to = call?.id ?? turn.id;
    d.onState("sending", to);
    d.tone((await d.send(to, words)) ? "sent" : "pause");
    if (phase === busy) wait();
  }

  function waiting(w: Phase & { at: "waiting" }, h: Hear): void {
    if (d.readsCall()) { // its own words are no call of his
      deafTo = n + frames(WAKE.OWN_MS);
      want = null;
      floor = w.vad.floor();
      ring.forget(n);
      return listen();
    }
    const r = w.vad.feed(h, ms(n), WAKE.PAUSE_MS);
    const quiet = w.vad.quiet(ms(n));
    const spoke = quiet === null ? null : n - at(quiet);
    if (spoke !== null) {
      if (w.from === null) {
        if (ms(n - spokeAt) > WAKE.READY_MS) d.ready();
        w.from = Math.max(0, at(w.vad.segments()[0]!.from) - frames(WAKE.PRE_MS));
        w.due = w.from + frames(WAKE.PIECE_MS);
      }
      spokeAt = spoke;
      const first = w.due === w.from + frames(WAKE.PIECE_MS);
      const over = r !== "speech";
      if ((over && spoke > checkedTo) || (!over && n >= w.due)) { piece(w.from, spoke, first); w.due = n + frames(WAKE.EVERY_MS); }
    }
    if (r !== "speech" && r !== "quiet") { floor = w.vad.floor(); listen(); }
    if (want && !running && ms(n - checkedAt) >= WAKE.GAP_MS) {
      const p = want;
      want = null;
      void check(p);
    }
    // Nothing older than a next piece could need stays in memory.
    ring.forget(Math.min(n - frames(WAKE.PIECE_MS), running ? (running as Piece).from : n, want ? (want as Piece).from : n));
  }

  listen();
  d.onState("waiting");
  return {
    /** One frame of sound and what was heard in it. */
    frame(samples: Float32Array, h: Hear): void {
      if (phase.at === "off" || leaving) return;
      n++;
      ring.push(samples, h);
      if (phase.at === "waiting") waiting(phase, h);
      else if (phase.at === "begin") began(phase, h, n);
      else if (phase.at === "sentence") hearWords(phase, h, n);
      else if (phase.at === "greeting" && n >= phase.till) {
        const { turn, from, text } = phase;
        turn.own = { text, to: n };
        yours(turn, from, n + frames(WAKE.BEGIN_MS));
      }
    },
    /** Ends it: what was heard is dropped and nothing of it is sent. `finish`: a whole sentence that is being written down still goes. */
    stop(finish = false): void {
      leaving = finish && phase.at === "busy";
      if (!leaving) end();
    },
    /** Frames of sound in memory (for the tests). */
    held: (): number => ring.size(),
  };
}
export type Listener = ReturnType<typeof createListener>;
