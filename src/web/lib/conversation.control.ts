import { hear, transcribe, type Clip, type Mic } from "@/lib/conversation.mic.ts";
import { PAUSE, resumeWords } from "@/lib/conversation.pause.ts";
import { CONV, type ConvState } from "@/lib/conversation.vad.ts";
import type { CueName } from "@/lib/cue.sets.ts";

// The conversation's pause (T-833, T-857), split out of conversation.loop.ts: "manager jeda" or the companion's Pause button stops sending
// without ending the talk; only short clips are written down, and "manager lanjut" or Resume listens again.

/** What the pause needs from its conversation. */
export interface PauseHost {
  gen: () => number;
  /** After an await: the session `g` was stopped, or stopped and started again. */
  stale: (g: number) => boolean;
  live: () => boolean;
  state: () => ConvState;
  closeMic: (keep: boolean) => Promise<Clip | null>;
  listen: (sound?: CueName | null) => Promise<void>;
  /** A fresh recording on the open mic. */
  restart: (m: Mic) => void;
  /** Opens or closes the mic for talking over the reply that plays now. */
  talkOver: (on: boolean) => void;
}

export function createPauseControl(h: PauseHost) {
  let on = false;

  /** Stops sending: an open mic is closed and listens again only for a resume phrase; a reply being worked on or played finishes first,
   *  and nothing said over it counts. */
  function pause(): void {
    if (on || !h.live()) return;
    on = true;
    const s = h.state();
    if (s === "speaking") return h.talkOver(false);
    if (s !== "listening" && s !== "adding" && s !== "hearing" && s !== "sending") return; // its next listen is a paused one
    void h.closeMic(false);
    void h.listen("pause");
  }

  /** Listens again (a resume phrase, or the Resume button); a reply playing now finishes first. */
  function resume(): void {
    if (!on || !h.live()) return;
    on = false;
    if (h.state() === "speaking") return h.talkOver(true); // its end gives the owner the turn
    if (h.state() !== "paused") return;
    void h.closeMic(false);
    void h.listen("resume");
  }

  /** A clip heard while paused: written down only when short, and only a resume phrase does anything. */
  async function clip(): Promise<void> {
    const g = h.gen();
    const c = await h.closeMic(true);
    if (h.stale(g) || !on) return;
    if (!c || c.heard < CONV.MIN_SPEECH_MS || c.heard > PAUSE.MAX_CLIP_MS) return h.listen(); // long speech: dropped unheard
    const out = await transcribe(c);
    if (h.stale(g) || !on) return;
    if (!("error" in out) && resumeWords(out.text)) return resume();
    return h.listen();
  }

  /** One level reading while paused: a short pause ends a clip (a resume phrase is short); no live words, no countdown. */
  function tick(m: Mic, now: number): void {
    const r = m.vad.feed(hear(m), now, CONV.QUICK_SILENCE_MS);
    if (r === "end" || r === "max") void clip();
    else if (r === "idle") h.restart(m);
  }

  return {
    /** Paused now. */
    get on(): boolean { return on; },
    /** The conversation started or ended: not paused. */
    clear(): void { on = false; },
    pause,
    resume,
    tick,
  };
}
