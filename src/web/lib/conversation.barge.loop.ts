import { keepStream } from "@/lib/mic.record.ts";
import { type ConvState, createVad, CONV, type Hear, speechWindows } from "@/lib/conversation.vad.ts";
import { bargeStream, type Clip, hear, levelOf, loadClip, micReport, type Mic, transcribe } from "@/lib/conversation.mic.ts";
import { createReplyOut, type ReplyOut } from "@/lib/conversation.out.ts";
import { traceInfo, traceTick } from "@/lib/voice.trace.ts";
import { BARGE, type BargeDecision, createBargeIn } from "@/lib/conversation.bargein.ts";
import { outcomeOf } from "@/lib/conversation.outcome.ts";
import { warn } from "@/lib/conversation.start.ts";
import { playClip, playLevel, type Playing } from "@/lib/conversation.play.ts";
import { stopAllSpeech, whileHeTalks } from "@/lib/voice.stop.ts";
import { clipState, endTalkClips } from "@/lib/voice.given.ts";
import type { ClipQueue } from "@/lib/voice.queue.ts";
import { tabAudio } from "@/lib/voice.unlock.ts";

// The reply side of the conversation loop (conversation.loop.ts): playing the manager's clips in turn, and the talk-over wiring (T-877,
// conversation.bargein.ts) that keeps a mic open while a reply plays: a voice ducks the reply, sustained speech through the duck pauses
// it at once (`held`) and his turn listens. Once the turn is over the loop knows what was said: his own words cut the reply for good and
// tell the host (confirmCut), anything else plays it on (resumeReply). A sound too brief to pause it is written down while the reply plays
// (`check`). What the words of either do is decided in conversation.outcome.ts. The loop owns the mic, the turn and the state; this owns the
// reply's own state (`r`).

/** A reply clip: the one playing (or loading), or one paused by talking over it, `at` seconds in (absent: it never sounded). */
export interface ReplyClip { id: string; audio: Promise<AudioBuffer | null>; at?: number }
/** What is held when the reply was paused between two clips: nothing to play, so playing it on goes to the next one. */
const GAP: ReplyClip = { id: "", audio: Promise.resolve(null) };
/** How far the talk-over detector got on one reply, for its `[barge] reply` summary. */
const STEPS = ["none", "duck", "pause", "resume", "cut"] as const;
type ReplyStep = (typeof STEPS)[number];
/** How many of a reply's last words the microphone may still hear once it has ended. */
const LAST_WORDS = 20;

const fresh = () => ({ ticks: 0, maxProb: 0, voiced: 0, step: "none" as ReplyStep });
/** One reply: how often it was paused for nothing, and the bar for the sound that did it last (createBargeIn). */
const newReply = () => ({ paused: 0, bar: 0 });

/** A brief sound over the reply of detector `det`, being written down. `ducks`: the reply stays low meanwhile; `done`: what its words do,
 *  once known; `joined`: a sentence followed at once, so its words are part of his turn. */
interface Check { det: unknown; d: BargeDecision; ducks: boolean; done: (() => void) | null; joined: boolean }

/** What the reply side needs from the loop. */
export interface BargeEnv {
  managerId: string;
  queue: ClipQueue;
  ctx: () => AudioContext | null;
  mic: () => Mic | null;
  setMic: (m: Mic) => void;
  state: () => ConvState;
  go: (s: ConvState) => void;
  live: () => boolean;
  stale: (g: number) => boolean;
  gen: () => number;
  /** Starts a new mic turn (any late mic grant for an older one is dropped) and returns its number; `turn` reads it. */
  nextTurn: () => number;
  turn: () => number;
  /** "Interrupt by talking" is on for this session. */
  barge: () => boolean;
  /** Paused by "manager jeda": no talk-over then. */
  paused: () => boolean;
  working: () => boolean;
  note: (note: string | null) => void;
  record: (m: Pick<Mic, "stream"> & Partial<Mic>) => Mic;
  closeMic: (keep: boolean) => Promise<unknown>;
  restart: (m: Mic) => void;
  listen: (sound?: "turn") => Promise<void>;
  startPreview: (my: number) => Promise<void>;
  /** The manager's turn runs, with the mic open for more of his words. */
  think: (working: boolean) => void;
  /** The owner starts talking over the reply: his turn is already hearing, nothing is due, the live words start over. */
  hearing: (now: number) => void;
  /** Keeps his words, said in session `g`, on the screen: heard, not sent. */
  row: (text: string, g: number) => void;
}

export function createBarge(e: BargeEnv) {
  /** The reply's own state. */
  const r = {
    play: null as Playing | null,
    playing: false,
    cur: null as ReplyClip | null, // the clip playing or loading
    held: null as ReplyClip | null, // the clip paused by talking over it, until his words show whether to resume or cut
    ahead: null as ReplyClip | null, // the next clip, fetched and decoded while one plays
    det: null as ReturnType<typeof createBargeIn> | null, // the talk-over detector while a reply plays with the mic open
    reply: newReply(), // a new one for each reply
    quiet: 0, // how long it had been quiet when his turn over the reply ended
    check: null as Check | null,
    vol: 1, // the reply's volume (BARGE.DUCK while the owner may be talking over it)
    cuts: 0, // one per reply cut short (or paused): a clip decoded for it meanwhile is not played
    saying: [] as string[], // the words of the reply played so far
    tail: "", // the last LAST_WORDS words of the reply played so far
    ended: null as { at: number; words: string } | null, // the reply that played to its end last: when, and its last words
    cutText: null as string | null, // the words of the reply the owner talked over: a transcript that is mostly them is echo
    interrupted: false, // the next message says the owner cut the spoken reply short
    out: null as ReplyOut | null, // where replies leave the page (the loopback while talk-over is on)
    wait: null as ReturnType<typeof setTimeout> | null,
    sum: fresh(), // this reply's talk-over summary
    said: new Map<string, string>(), // clip id -> its words, for the echo check
  };

  /** Fetches and decodes the next ready clip; null when none is ready. */
  function load(): ReplyClip | null {
    const id = e.queue.next(Date.now());
    const c = e.ctx();
    return id === null || !c ? null : { id, audio: loadClip(id, c, e.ctx) };
  }

  /** Runs `fn` after `ms` in place of whatever was waiting (one pending step at a time). */
  function later(fn: () => void, ms: number): void {
    if (r.wait) clearTimeout(r.wait);
    r.wait = setTimeout(() => { r.wait = null; fn(); }, ms);
  }

  /** Clip `id` is being read out: its words count as said. */
  function saying(id: string): void {
    const text = r.said.get(id) ?? "";
    r.saying = [...r.saying, text].slice(-3);
    r.tail = `${r.tail} ${text}`.trim().split(/\s+/).slice(-LAST_WORDS).join(" ");
  }

  /** Plays the next ready clip; `from` is a held clip, playing on from its `at`. */
  async function playNext(from: ReplyClip | null = null): Promise<void> {
    if (r.playing || !e.live() || !e.ctx()) return;
    const next = from ?? r.ahead ?? load();
    if (!from) r.ahead = null;
    if (!next) return idle();
    const g = e.gen(), k = r.cuts;
    r.playing = true;
    r.cur = next;
    e.go("speaking");
    if (e.barge() && !e.paused() && !e.mic()) void openBarge();
    const audio = await next.audio;
    const c = e.ctx();
    if (e.stale(g) || !c || k !== r.cuts) return; // ended, or the owner cut (or paused) the reply meanwhile
    if (!audio || e.queue.stale(next.id)) { clipState(next.id, "end"); r.cur = null; r.playing = false; return playNext(); } // skipped: gone, unreadable, or of a turn a newer one cut short
    r.ahead ??= load();
    if (next.at === undefined) saying(next.id);
    clipState(next.id, "start");
    r.play = playClip(c, audio, () => { clipState(next.id, "end"); r.play = null; r.cur = null; r.playing = false; void playNext(); }, next.id, next.at ?? 0);
    r.play.volume(r.vol);
  }

  /** Sends replies through the loopback (the echo canceller's reference) once the audio runs; closed again if the session ended. */
  async function openOut(g: number): Promise<void> {
    const c = e.ctx();
    if (e.stale(g) || !c || typeof Audio !== "function") return;
    const o = await createReplyOut(c, tabAudio("reply"));
    if (e.stale(g)) return o.close();
    r.out = o;
  }

  /** Keeps a mic open while the reply plays, for talking over it; a refused mic only means no talk-over this time. */
  async function openBarge(): Promise<void> {
    const my = e.nextTurn();
    let stream: MediaStream;
    try {
      stream = await bargeStream();
    } catch (err) {
      warn("the mic could not stay open while the reply plays")(err);
      return;
    }
    const c = e.ctx();
    if (!keepStream(stream, () => my !== e.turn() || e.state() !== "speaking" || !e.ctx()) || !c) return;
    e.setMic(e.record(levelOf(c, stream)));
    r.det = createBargeIn(r.reply.bar);
    traceInfo("open", { ...micReport(stream), out: r.out?.mode ?? "direct" });
    // A dead or silent mic (a system-audio tap that ended, R1 of the plan) is logged; an ended one stops talk-over for this reply.
    stream.getAudioTracks().forEach((t) => {
      t.onended = () => {
        if (e.mic()?.stream !== stream) return;
        traceInfo("mic ended", { ...micReport(stream) });
        if (e.state() === "speaking") shut(); // else the reply is paused: the quiet that follows ends his turn, which plays it on
      };
      t.onmute = () => { if (e.mic()?.stream === stream) traceInfo("mic muted", { ...micReport(stream) }); };
    });
  }

  /** No talking over the reply from now on: its volume is back and the mic for it closed (or not opened any more). */
  function shut(): void {
    r.det = null;
    r.vol = 1;
    r.play?.volume(1);
    void e.closeMic(false);
    settle();
  }

  const reach = (s: ReplyStep) => { if (STEPS.indexOf(s) > STEPS.indexOf(r.sum.step)) r.sum.step = s; };
  /** One `[barge] reply` line per reply heard with the mic open: its top speech probability, its ticks at BARGE.PROB and the furthest
   *  step (or, with no duck, the gate that held: the probability, or speech too short). */
  function report(): void {
    const s = r.sum;
    r.sum = fresh();
    if (!s.ticks) return;
    traceInfo("reply", { ticks: s.ticks, maxProb: Number(s.maxProb.toFixed(2)), voiced: s.voiced, step: s.step,
      ...(s.step === "none" ? { blocked: s.maxProb < BARGE.PROB ? "prob" : "short" } : {}) });
  }

  /** Stops the reply playing now and drops the rest of it (late clips of its turn too); the next message says it was cut short. */
  function stopReply(): void {
    r.interrupted = true;
    r.cuts++;
    report();
    r.play?.stop();
    r.play = null;
    r.cur = null;
    r.held = null;
    r.playing = false;
    r.ahead = null;
    r.det = null;
    r.reply = newReply();
    r.vol = 1;
    r.saying = [];
    r.tail = "";
    r.ended = null;
    e.queue.cut();
    endTalkClips();
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    whileHeTalks("stop");
    settle();
  }

  /** Sets the reply's volume: low while a voice is being judged, or a brief sound over it is written down. */
  function volume(): void {
    r.vol = r.det?.ducked() || (r.check?.ducks && r.check.det === r.det) ? BARGE.DUCK : 1;
    r.play?.volume(r.vol);
  }

  /** Writes down a sound over the reply that was too brief to pause it (`d`), from what the open recording holds so far. After a duck
   *  (`ducks`) the reply stays low for at most STOP_CHECK_MS; its words count also when they come later. */
  async function check(m: Mic, d: BargeDecision, ducks: boolean): Promise<void> {
    const { rec, chunks, recAt } = m;
    if (rec.state === "inactive") return; // the mic just ended
    const g = e.gen(), reply = r.reply, said = r.saying;
    const c: Check = r.check = { det: r.det, d, ducks, done: null, joined: false };
    const wait = setTimeout(() => { c.ducks = false; volume(); }, BARGE.STOP_CHECK_MS);
    const clip = new Promise<Clip>((resolve) => {
      rec.addEventListener("dataavailable", () => {
        const ms = Date.now() - recAt;
        resolve({ blob: new Blob(chunks, { type: rec.mimeType }), ms, heard: d.to - d.from, clear: d.clear, speech: speechWindows([d], recAt, ms) });
      }, { once: true });
      rec.requestData();
    });
    const out = await clip.then(transcribe).catch((err: unknown) => { warn(`a brief sound over ${e.managerId}'s reply could not be written down`)(err); return null; });
    clearTimeout(wait);
    c.ducks = false;
    if (c.joined) return;
    c.done = () => {
      if (!out || "error" in out) return;
      const o = outcomeOf({ text: out.text, clear: d.clear, said, brief: true });
      if (o.startsWith("stop") && reply === r.reply) {
        reach("cut");
        if (cutHere()) stopAllSpeech({ cut: true });
      }
      if (o.endsWith("row")) e.row(out.text, g);
    };
    if (r.check === c) settle();
    else c.done();
  }

  /** Does what the brief sound's words say, but not while a voice goes on: "stop" may be the first word of a sentence. */
  function settle(): void {
    const c = r.check;
    if (!c?.done || (r.det && r.det === c.det && !r.det.idle())) return;
    r.check = null;
    volume();
    c.done();
  }

  /** One level reading while a reply plays with the mic open: the owner talking over it ducks, then pauses it. */
  function bargeTick(now: number): void {
    const m = e.mic(), ctx = e.ctx();
    if (!m || !r.det || !ctx) return;
    const h = hear(m);
    const level = playLevel(ctx);
    const step = r.det.feed(h, level, m.vad.floor(), now);
    traceTick({ t: now, rms: h.rms, play: level, prob: h.prob, step });
    r.sum.ticks++;
    if (h.prob !== null) { r.sum.maxProb = Math.max(r.sum.maxProb, h.prob); if (h.prob >= BARGE.PROB) r.sum.voiced++; }
    const d = step === "none" || step === "duck" ? null : r.det.decision();
    if (d) traceInfo("decision", { speechMs: d.speechMs, meanProb: d.meanProb, drop: d.drop, decision: d.step, reason: d.reason });
    if (step === "cut" && d) return cutIn(m, h, now, d.from, d.clear);
    if (step === "duck") reach("duck");
    const checking = r.check?.det === r.det; // one at a time, and the recording it reads from goes on
    if (d?.brief && !checking) void check(m, d, step === "restore");
    else if (!checking && r.det.idle() && now - m.recAt >= BARGE.ROLL_MS) e.restart(m); // keeps the pre-roll before his first word short
    if (step !== "none") volume();
    settle();
  }

  /** A voice over the reply: the reply pauses now, with no wait for the words; what is queued behind it stays, and the host is not told.
   *  The open mic (with what it recorded since `from`, when the voice began, `clear` ms of it clear) is his turn, already hearing. When
   *  that turn is over, confirmCut or resumeReply decides. */
  function cutIn(m: Mic, h: Hear, now: number, from: number, clear: number | null): void {
    const c = r.check;
    if (c && c.det === r.det && from - c.d.to <= CONV.QUICK_SILENCE_MS) { // the brief sound was the first word of this sentence
      c.joined = true;
      r.check = null;
      from = c.d.from;
      clear = clear === null || c.d.clear === null ? null : clear + c.d.clear;
    }
    r.cutText = r.saying.join(" ");
    reach("pause");
    r.cuts++;
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    r.held = r.cur ? { ...r.cur, at: r.play ? r.play.pause() : r.cur.at } : GAP;
    r.play = null;
    r.cur = null;
    r.playing = false;
    r.det = null;
    r.vol = 1;
    m.vad = createVad(m.recAt, m.vad.floor(), Math.max(m.recAt, from), clear);
    m.vad.feed(h, now); // this frame was his voice: the speech so far counts toward the turn
    e.hearing(now);
    void e.startPreview(e.turn());
    whileHeTalks("wait");
    settle();
  }

  /** The reply paused for nothing, to play on from a little before where it stopped; it is no longer held. */
  function takeHeld(): ReplyClip | null {
    whileHeTalks("go on"); // while it is still held: with no reply at all, a pause he pressed himself would be dropped
    const h = r.held;
    r.held = null;
    const times = Math.min(++r.reply.paused, BARGE.AGAIN_QUIET_MS.length);
    r.reply.bar = r.quiet < BARGE.AGAIN_QUIET_MS[times - 1]! ? times : 0; // what paused it may still sound
    return h?.at === undefined ? h : { ...h, at: Math.max(0, h.at - BARGE.RESUME_BACK_S) };
  }

  /** A false interruption (no words of his own): the paused reply plays on; nothing was sent and the host was never told. */
  function resumeReply(): Promise<void> {
    reach("resume");
    return playNext(takeHeld());
  }

  /** His own words: the paused reply is cut for good (late clips of its turn too), every other player in the tab stops, the host stops
   *  making the rest of the reply, and his message is marked as an interruption. */
  function confirmCut(): void {
    if (!r.held) return;
    reach("cut");
    stopReply();
    stopAllSpeech({ cut: true });
  }

  /** This conversation's part of "stop all speech" (voice.stop.ts): a reply playing stops and the owner's turn starts; a reply paused
   *  while the owner talks is cut for good. */
  function cutHere(): boolean {
    if (r.held) { stopReply(); return true; } // he is already talking: his turn goes on
    if (e.state() !== "speaking") return false;
    stopReply();
    void e.closeMic(false);
    void e.listen("turn");
    return true;
  }

  /** Nothing ready to play: a missing chunk is waited for a moment, else the reply is over for now. */
  function idle(): void {
    const ms = e.queue.retryIn(Date.now());
    if (ms !== null) return later(() => void playNext(), ms);
    afterPlay();
  }

  function afterPlay(): void {
    // The reply's end frame came and its last clip played: the owner's turn starts now, even while the manager still works.
    // Only a message in the middle of the work was read (T-2345): he may add to it, on an open mic without a tone.
    // Paused, the mic goes back to waiting for "manager lanjut" with no tone. The mic kept open for talking over it closes.
    r.reply = newReply();
    shut();
    report();
    r.saying = [];
    if (r.tail) r.ended = { at: Date.now(), words: r.tail };
    r.tail = "";
    if (!e.paused() && !e.queue.over(e.managerId) && e.working()) return later(() => e.think(true), CONV.POST_PLAY_MS);
    later(() => void e.listen("turn"), CONV.POST_PLAY_MS);
  }

  return { r, load, later, playNext, openOut, openBarge, shut, bargeTick, takeHeld, resumeReply, confirmCut, cutHere, stopReply, report };
}
