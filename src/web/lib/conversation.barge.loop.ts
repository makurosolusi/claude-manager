import { type ConvState, createVad, CONV, type Hear, type Vad } from "@/lib/conversation.vad.ts";
import type { BarVoice, Heard } from "@/lib/conversation.voice.ts";
import { type Clip, hear, levelOf, loadClip, micReport, type Mic, type MicRead, openClip, transcribe } from "@/lib/conversation.mic.ts";
import type { createKept } from "@/lib/conversation.kept.ts";
import { createReplyOut, type ReplyOut } from "@/lib/conversation.out.ts";
import { traceInfo, traceTick } from "@/lib/voice.trace.ts";
import { BARGE, type BargeDecision, createBargeIn } from "@/lib/conversation.bargein.ts";
import { outcomeOf } from "@/lib/conversation.outcome.ts";
import { warn } from "@/lib/conversation.start.ts";
import { keepHeld } from "@/lib/held.client.ts";
import { playClip, playLevel, type Playing } from "@/lib/conversation.play.ts";
import { stopAllSpeech, whileHeTalks } from "@/lib/voice.stop.ts";
import type { CueName } from "@/lib/cue.sets.ts";
import { clipState, endTalkClips } from "@/lib/voice.given.ts";
import type { ClipQueue } from "@/lib/voice.queue.ts";
import { tabAudio } from "@/lib/voice.unlock.ts";

// The reply side of the conversation loop (conversation.loop.ts): playing the manager's clips in turn, and the talk-over wiring (T-877,
// conversation.bargein.ts) that reads the mic while a reply plays: a voice ducks the reply, sustained speech through the duck pauses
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
/** One reply: how often it was paused for nothing, and the bar for the sound that did it last, a tone or not (createBargeIn); `opened`:
 *  a voice like his opened that bar once. If it was not him after all, the next one like it must not pause the reply again. */
export const newReply = () => ({ paused: 0, bar: 0, tone: false, opened: false });

/** The speech that goes on since the bar, and who listens for his voice in it. */
interface Stretch { vad: Vad; voice: BarVoice }

/** A brief sound over the reply of detector `det`, said in session `g` while the clips `said` were heard, as recorded in `clip`. */
interface Brief { det: unknown; d: BargeDecision; clip: Promise<Clip>; reply: ReturnType<typeof newReply>; said: string[]; g: number }
/** One being written down. `ducks`: the reply stays low meanwhile; `done`: what its words do, once known; `joined`: a sentence followed at
 *  once, so its words are part of his turn; `next`: those that came meanwhile, checked after it, one at a time. */
interface Check extends Brief { ducks: boolean; done: (() => void) | null; joined: boolean; next: Brief[] }

/** What the reply side needs from the loop. */
export interface BargeEnv {
  managerId: string;
  queue: ClipQueue;
  ctx: () => AudioContext | null;
  /** The conversation's one microphone. */
  kept: ReturnType<typeof createKept>;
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
  /** "Interrupt by talking" is on for the reply. */
  barge: () => boolean;
  /** A reply begins: the setting as last read counts from here; true when that changed it. */
  takeBarge: () => boolean;
  /** Paused by "manager jeda": no talk-over then. */
  paused: () => boolean;
  working: () => boolean;
  note: (note: string | null) => void;
  record: (m: MicRead) => Mic;
  closeMic: (keep: boolean) => Promise<unknown>;
  restart: (m: Mic) => void;
  listen: (sound?: CueName) => Promise<void>;
  startPreview: (my: number) => Promise<void>;
  /** The manager's turn runs, with the mic open for more of his words. */
  think: (working: boolean) => void;
  /** The owner starts talking over the reply: his turn is already hearing, nothing is due, the live words start over. `opened`: the
   *  speech went on under the bar, so he may have been speaking for a while; `heard`: his voice opened it. */
  hearing: (now: number, opened: boolean, heard: Heard | null) => void;
  /** Listens for his voice under a bar. */
  atBar: () => BarVoice;
  /** A clip begins to play. */
  plays: (audio: AudioBuffer) => void;
  /** A clip of the reply made its last sound now. */
  sounded: () => void;
  /** Keeps his words, said in session `g`, on the screen: heard, not sent. */
  row: (text: string, g: number) => void;
  /** Words of his for this manager wait there already. */
  rowed: () => boolean;
  sendRow: () => void;
  /** "manager jeda". */
  pause: () => void;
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
    clear: null as number | null, // the clear voice in that turn
    check: null as Check | null,
    stretch: null as Stretch | null,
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
    turns: new Map<string, string>(), // clip id -> the turn it belongs to: a reply is the clips of one turn
    began: null as string | null, // the turn of the reply that began last
    deaf: false, // its loopback was to open and did not: it plays directly and is not listened over
  };
  const checks = new Set<Check>(); // the ones not done yet, also of an older detector
  /** One of them may be the "Kirim." that sends the held row, so it waits for them; for none of a talk that ended. */
  const keepRow = () => keepHeld("check", [...checks].some((c) => !e.stale(c.g)));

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
    const cuts = r.cuts;
    begin(next.id);
    if (cuts !== r.cuts) return; // what waited for the talk-over to end cut the reply
    const g = e.gen(), k = r.cuts;
    r.playing = true;
    r.cur = next;
    e.go("speaking");
    // A loopback on its way is waited for, so the clip does not move over to it in the middle; it has its own time limit.
    const loop = e.barge() && opening?.g === g ? opening.done : null;
    if (!e.mic()) {
      if (!loop && e.barge() && !e.paused()) void openBarge();
      else e.nextTurn(); // a listen() still waiting for its microphone is over
    }
    if (!e.barge()) e.kept.drop(); // a phone plays through its loudspeaker, at full volume, only while no microphone is open
    const [audio] = await Promise.all([next.audio, loop]);
    const c = e.ctx();
    if (e.stale(g) || !c || k !== r.cuts) return; // ended, or the owner cut (or paused) the reply meanwhile
    if (loop && !e.mic() && !e.paused()) void openBarge();
    if (!audio || e.queue.stale(next.id)) { clipState(next.id, "end"); r.cur = null; r.playing = false; return playNext(); } // skipped: gone, unreadable, or of a turn a newer one cut short
    r.ahead ??= load();
    if (next.at === undefined) { saying(next.id); e.plays(audio); }
    clipState(next.id, "start");
    r.play = playClip(c, audio, () => { e.sounded(); clipState(next.id, "end"); r.play = null; r.cur = null; r.playing = false; void playNext(); }, next.id, next.at ?? 0);
    r.play.volume(r.vol);
  }

  let opening: { g: number; done: Promise<void> } | null = null; // the loopback being opened, and for which session
  /** Sends replies through the loopback (the echo canceller's reference) once the audio runs; closed again if the session ended or the
   *  setting was turned off meanwhile. */
  function openOut(g: number): Promise<void> {
    const c = e.ctx();
    if (e.stale(g) || !c || typeof Audio !== "function" || r.out) return Promise.resolve();
    if (opening?.g === g) return opening.done;
    const mine = { g, done: Promise.resolve() };
    opening = mine;
    mine.done = createReplyOut(c, tabAudio("reply"))
      .then((o) => { if (e.stale(g) || !e.barge()) o.close(); else r.out = o; })
      .catch(warn("the reply loopback could not open"))
      .finally(() => { if (opening === mine) opening = null; });
    return mine.done;
  }

  /** At the first clip of a reply the setting as it is now counts, and the loopback follows it. A clip with no turn (a notice, an older
   *  host) is a reply of its own, unless one is going on. */
  function begin(id: string): void {
    if (!id) return; // nothing to play (GAP)
    const turn = r.turns.get(id);
    if (turn === undefined ? e.queue.open() || e.queue.pending() : turn === r.began) return;
    if (turn !== undefined) r.began = turn;
    r.deaf = false;
    if (!e.takeBarge()) return;
    if (!e.barge()) {
      if (e.mic()) { shut(); report(); } // the reply before it was listened over until now
      r.out?.close();
      r.out = null;
      return;
    }
    const g = e.gen(), began = r.began;
    void openOut(g).then(() => { if (r.began === began) r.deaf = r.out?.mode !== "loopback"; });
  }

  /** Reads the mic while the reply plays, for talking over it; a refused mic only means no talk-over this time. */
  async function openBarge(): Promise<void> {
    const my = e.nextTurn();
    if (r.deaf) return;
    let stream: MediaStream;
    try {
      stream = await e.kept.open();
    } catch (err) {
      warn("the mic could not stay open while the reply plays")(err);
      return;
    }
    const c = e.ctx();
    if (my !== e.turn() || e.state() !== "speaking" || !c) return;
    e.setMic(e.record(levelOf(c, stream)));
    r.det = createBargeIn(r.reply.bar, r.reply.tone);
    traceInfo("open", { ...micReport(stream), out: r.out?.mode ?? "direct" });
    // A dead or silent mic (a system-audio tap that ended, R1 of the plan) is logged; an ended one stops talk-over for this reply.
    e.kept.use({
      ended: () => {
        traceInfo("mic ended", { ...micReport(stream) });
        if (e.state() === "speaking") shut(); // else the reply is paused: the quiet that follows ends his turn, which plays it on
      },
      muted: () => traceInfo("mic muted", { ...micReport(stream) }),
    });
  }

  /** No talking over the reply from now on: its volume is back and the mic is not read any more. */
  function shut(): void {
    r.det = r.stretch = null;
    r.vol = 1;
    r.play?.volume(1);
    void e.closeMic(false);
    settle();
    keepRow(); // the talk may have ended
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
    if (r.play) e.sounded();
    r.play?.stop();
    r.play = null;
    r.cur = null;
    r.held = null;
    r.playing = false;
    r.ahead = null;
    r.det = r.stretch = null;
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

  /** A sound over the reply that was too brief to pause it (`d`), with what the open recording holds so far. */
  const brief = (m: Mic, d: BargeDecision): Brief =>
    ({ det: r.det, d, clip: openClip(m, [d], d.to - d.from, d.clear), reply: r.reply, said: r.saying, g: e.gen() });

  /** Writes a brief sound down. After a duck (`ducks`) the reply stays low for at most STOP_CHECK_MS; its words count also when they come
   *  later. Then the first of `next` is. */
  async function check(b: Brief, ducks: boolean, next: Brief[] = []): Promise<void> {
    const c: Check = { ...b, ducks, done: null, joined: false, next };
    checks.add(c);
    keepRow();
    if (!r.check || r.check.det !== r.det) r.check = c;
    const wait = setTimeout(() => { c.ducks = false; volume(); }, BARGE.STOP_CHECK_MS);
    const out = await c.clip.then((clip) => transcribe(clip, true)).catch((err: unknown) => { warn(`a brief sound over ${e.managerId}'s reply could not be written down`)(err); return null; });
    clearTimeout(wait);
    c.ducks = false;
    if (c.joined) return;
    c.done = () => {
      if (out && !("error" in out)) act(c, out.text);
      const [first, ...rest] = c.next;
      if (first) void check(first, false, rest);
      checks.delete(c);
      keepRow();
    };
    if (r.check === c) settle();
    else c.done();
  }

  /** Does what the words of a brief sound mean (conversation.outcome.ts). A reply that is over by then is not stopped. */
  function act({ d, reply, said, g }: Brief, text: string): void {
    const o = outcomeOf({ text, clear: d.clear, said, brief: true, row: e.rowed() });
    if ((o === "send" || o === "pause") && e.stale(g)) return;
    if (o === "pause") e.pause();
    if (reply === r.reply && !o.startsWith("on")) cutNow(o === "pause" ? "pause" : o === "send" ? "sent" : "turn");
    if (o === "send") e.sendRow();
    if (o.endsWith("row")) e.row(text, g);
  }

  /** Does what the brief sound's words say, but not while a voice goes on: "stop" may be the first word of a sentence. */
  function settle(): void {
    const c = r.check;
    if (!c?.done || (r.det && r.det === c.det && !r.det.idle())) return;
    r.check = null;
    volume();
    c.done();
  }

  /** The brief sounds that end within a word's pause before `from` begin his sentence: from where the first of them began, and its clear
   *  voice with theirs. */
  function joined(from: number, clear: number | null): { from: number; clear: number | null } {
    const c = r.check;
    const near = (b: Brief): boolean => {
      if (b.det !== r.det || from - b.d.to > CONV.QUICK_SILENCE_MS) return false;
      from = b.d.from;
      clear = clear === null || b.d.clear === null ? null : clear + b.d.clear;
      return true;
    };
    while (c?.next.length && near(c.next.at(-1)!)) c.next.pop();
    if (c && !c.next.length && near(c)) {
      c.joined = true;
      r.check = null;
      checks.delete(c);
      keepRow();
    }
    return { from, clear };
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
    follow(m, h, now);
    if (step === "cut" && d) return r.stretch?.vad.segments().length ? takeStretch(m, r.stretch.vad, null) : cutIn(m, h, now, d.from, d.clear);
    if (step === "duck") reach("duck");
    const c = r.check?.det === r.det ? r.check : null; // one at a time, and the recording it reads from goes on
    if (d?.brief && m.rec.state !== "inactive") { // else the mic just ended
      if (c) c.next.push(brief(m, d));
      else void check(brief(m, d), step === "restore");
    } else if (!c && r.det.idle() && !r.stretch?.vad.segments().length && now - m.recAt >= BARGE.ROLL_MS) e.restart(m); // keeps the pre-roll before his first word short
    if (step !== "none") volume();
    settle();
  }

  /** Under the bar the sound only ducks, and he may be the one speaking now: once he is heard in it, the reply pauses. Speech that goes on
   *  when the bar is gone is followed to its end: what pauses the reply then began before. */
  function follow(m: Mic, h: Hear, now: number): void {
    const det = r.det!, barred = det.barred();
    let s = r.stretch;
    // A look on its way keeps its stretch: he may have said it all already.
    if (s && !s.voice.busy() && (s.vad.quiet(now) ?? (barred ? 0 : Infinity)) >= BARGE.STRETCH_GAP_MS) s = null;
    if (barred) s ??= { vad: createVad(now, m.vad.floor()), voice: e.atBar() };
    r.stretch = s;
    if (!s) return;
    const { vad, voice } = s;
    vad.feed(h, now);
    if (barred && !r.reply.opened) voice.look(m, vad, (heard) => {
      if (r.det !== det || r.stretch?.vad !== vad || e.mic() !== m || e.state() !== "speaking") return;
      r.reply.opened = true;
      takeStretch(m, vad, heard);
    });
  }

  /** The reply pauses, and his turn begins where the stretch of speech in `vad` began; `heard`: his voice in it. */
  function takeStretch(m: Mic, vad: Vad, heard: Heard | null): void {
    const from = vad.segments()[0]!.from;
    dropChecks((b) => b.d.to > from); // his turn has those words
    pauseFor(m, vad, Date.now(), true, heard);
  }

  /** Forgets the brief sounds of this detector that `mine` picks: their words are part of his turn. */
  function dropChecks(mine: (b: Brief) => boolean): void {
    const c = r.check;
    if (!c || c.det !== r.det) return;
    c.next = c.next.filter((b) => !mine(b));
    if (!mine(c)) return;
    c.joined = true;
    r.check = null;
    checks.delete(c);
    keepRow();
  }

  /** A voice over the reply pauses it. The open mic (with what it recorded since `from`, when the voice began, `clear` ms of it clear) is
   *  his turn. */
  function cutIn(m: Mic, h: Hear, now: number, from: number, clear: number | null): void {
    ({ from, clear } = joined(from, clear));
    const vad = createVad(m.recAt, m.vad.floor(), Math.max(m.recAt, from), clear);
    vad.feed(h, now); // this frame was his voice: the speech so far counts toward the turn
    pauseFor(m, vad, now, false);
  }

  /** The reply pauses now, with no wait for the words; what is queued behind it stays, and the host is not told. The open mic, with the
   *  speech `vad` found in it, is his turn, already hearing. When that turn is over, confirmCut or resumeReply decides. */
  function pauseFor(m: Mic, vad: Vad, now: number, opened: boolean, heard: Heard | null = null): void {
    r.cutText = r.saying.join(" ");
    reach("pause");
    r.cuts++;
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    r.held = r.cur ? { ...r.cur, at: r.play ? r.play.pause() : r.cur.at } : GAP;
    r.play = null;
    r.cur = null;
    r.playing = false;
    r.det = r.stretch = null;
    r.vol = 1;
    m.vad = vad;
    e.hearing(now, opened, heard);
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
    r.reply.tone = r.clear !== null && r.clear < CONV.CLEAR_MS;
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

  /** A brief word of his ends the reply, and what the host still makes of it: also between two sentences, when nothing plays. */
  function cutNow(sound: CueName): void {
    reach("cut");
    if (!cutHere(sound)) {
      stopReply();
      if (e.state() === "adding" || e.state() === "thinking") void e.listen(sound); // nothing more is due: his own turn
    }
    stopAllSpeech({ cut: true });
  }

  /** This conversation's part of "stop all speech" (voice.stop.ts): a reply playing stops and the owner's turn starts; a reply paused
   *  while the owner talks is cut for good. */
  function cutHere(sound: CueName = "turn"): boolean {
    if (r.held) { stopReply(); return true; } // he is already talking: his turn goes on
    if (e.state() !== "speaking") return false;
    stopReply();
    void e.closeMic(false);
    void e.listen(sound);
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
    // Paused, the mic goes back to waiting for "manager lanjut" with no tone. The mic is not read for talking over it any more.
    // While more sentences of it may come it is the same reply, so a "stop" known only then still stops the rest.
    if (!e.queue.open()) r.reply = newReply();
    const cuts = r.cuts;
    shut();
    if (cuts !== r.cuts) return; // it did just now
    report();
    r.saying = [];
    if (r.tail) r.ended = { at: Date.now(), words: r.tail };
    r.tail = "";
    if (!e.paused() && !e.queue.over(e.managerId) && e.working()) return later(() => e.think(true), CONV.POST_PLAY_MS);
    later(() => void e.listen("turn"), CONV.POST_PLAY_MS);
  }

  return { r, load, later, playNext, openOut, openBarge, shut, bargeTick, takeHeld, resumeReply, confirmCut, cutHere, stopReply, report };
}
