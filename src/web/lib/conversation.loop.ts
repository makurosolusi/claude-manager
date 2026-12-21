import { keepStream, MIC_SAY, micError, previewSend, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { claimClips, isClipId, noteInput, type VoiceEvent } from "@/lib/voice.browser.ts";
import { putReplies } from "@/lib/voice.replies.ts";
import { CONV, CONV_SAY, countdownOf, createVad, endWords, type ConvState, type Hear } from "@/lib/conversation.vad.ts";
import { bargeStream, hear, levelOf, loadClip, micReport, record as recordOn, releaseMic, transcribe, type Clip, type Mic } from "@/lib/conversation.mic.ts";
import { createReplyOut, type ReplyOut } from "@/lib/conversation.out.ts";
import { traceInfo, traceTick } from "@/lib/voice.trace.ts";
import { BARGE, createBargeIn, echoOf, INTERRUPT_MARK } from "@/lib/conversation.bargein.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { createPauseControl } from "@/lib/conversation.control.ts";
import { prepare, warn } from "@/lib/conversation.start.ts";
import { cueChoiceOf, DEFAULT_CUE_PREFS, type CuePrefs } from "@/lib/cue.options.ts";
import type { CueName } from "@/lib/cue.sets.ts";
import { setConversationOn } from "@/lib/conversation.lock.ts";
import { playClip, playLevel, type Playing } from "@/lib/conversation.play.ts";
import { ClipQueue } from "@/lib/voice.queue.ts";
import { liveFromSettings } from "@/lib/live.options.ts";
import { finalWords } from "@/lib/live.transcript.ts";
import { LIVE_FALLBACK, type LivePreview } from "@/lib/live.fallback.ts";
import { startConvLive } from "@/lib/conversation.live.ts";
import { endSilenceOf } from "@/lib/conversation.endpoint.ts";
import { playCueSound } from "@/lib/conversation.cue.ts";
import { addSpeechPlayer, stopAllSpeech } from "@/lib/voice.stop.ts";

// The conversation mic (docs/plans/conversation-mic-t756.md): listen until the owner stops talking, write it down and send it, wait for the
// manager, play its spoken reply in this tab, listen again, until the owner turns it off. The mic is closed while the reply plays (iOS sends
// playback to the earpiece while a mic is live) and opened again for each listening turn. Replies play through one AudioContext made in the
// start click, which is what unlocks sound in Safari. A turn ends after a 3 s pause, 1.5 s after a finished sentence (T-827) (counted down on screen, or sent at once with sendNow);
// while the manager works on it the mic stays open ("adding"), and anything more the owner says goes as another message (T-819).
// "manager jeda" pauses it (T-833, conversation.pause.ts): nothing is sent, only short clips are written down until "manager lanjut".
// With "Interrupt by talking" on (the default, T-877, conversation.bargein.ts) the reply plays through a loopback peer connection, the echo
// canceller's reference (conversation.out.ts), and the mic stays open while it plays: a voice ducks the reply, a voice that keeps its level
// through the duck pauses it, and his words become the next turn. Only when they are words of his own (not empty, not the reply's echo) is
// the reply cut, the host told and the message marked as an interruption; otherwise the reply resumes where it paused.
// `interrupt()` (Space, Esc, a tap on the companion or the subtitle bar) cuts a reply at once and listens.

export { hostWhy, missingKeys } from "@/lib/conversation.keys.ts";
export { repliesOffNote } from "@/lib/conversation.start.ts";

export interface ConvDeps {
  managerId: string;
  /** Sends the owner's words as a dictated message; false (or `{ failed: reason }`, the reason in plain words) when it was not accepted. */
  send: (text: string) => void | Promise<boolean | { failed: string }>;
  /** The manager's turn is running. */
  working: () => boolean;
  onState: (s: ConvState) => void;
  onNote: (note: string | null, href: string | null) => void;
  /** The words heard so far this turn, live ("" = none or turn over); absent = no live preview. */
  onLive?: (text: string) => void;
  /** Seconds left before a pause sends the turn (3, 2, 1), null when no pause is counting down. */
  onPause?: (left: number | null) => void;
}

/** The note after one failed send: the turn went back to listening; the reason follows. */
export const SEND_FAILED = "Not sent, your words are kept in the chat box.";

/** Clip words remembered for the echo check. */
const SAID_MAX = 16;

/** A reply clip: the one playing (or loading), or one paused by talking over it, `at` seconds in. */
interface ReplyClip { id: string; audio: Promise<AudioBuffer | null>; at?: number }
/** How far the talk-over detector got on one reply, for its `[barge] reply` summary. */
const STEPS = ["none", "duck", "pause", "resume", "cut"] as const;
type ReplyStep = (typeof STEPS)[number];

type AudioSessionNav = Navigator & { audioSession?: { type: string } };
/** Safari's audio session (not in every browser; not verified on iOS). */
const setAudioSession = (type: string) => { const a = (navigator as AudioSessionNav).audioSession; if (a) a.type = type; };

/** One conversation for one manager. `start()` must run inside the click; `stop(note)` ends it from any state; `sendNow()` ends a pause
 *  in speech; `pause()` stops sending like "manager jeda", `resume()` listens again. */
export function createConversation(d: ConvDeps) {
  let state: ConvState = "off";
  let gen = 0; // one per start: a late answer from an ended session is ignored
  let turn = 0; // one per mic open or close: a late mic grant for an old turn is dropped
  let ctx: AudioContext | null = null;
  let mic: Mic | null = null;
  let preview: LivePreview | null = null; // the live preview of this listening turn (browser, else the server once speech starts)
  let liveWords = ""; // its words when the mic closed
  let heard = "", heardAt: number | null = null; // the latest live words of this turn and when they came (conversation.endpoint.ts)
  let timer: ReturnType<typeof setInterval> | null = null;
  let wait: ReturnType<typeof setTimeout> | null = null;
  let play: Playing | null = null;
  let playing = false;
  let barge = true; // "Interrupt by talking" (read at start)
  let det: ReturnType<typeof createBargeIn> | null = null; // the talk-over detector while a reply plays with the mic open
  let vol = 1; // the reply's volume (BARGE.DUCK while the owner may be talking over it)
  let cuts = 0; // one per reply cut short (or paused): a clip decoded for it meanwhile is not played
  let cur: ReplyClip | null = null; // the clip playing or loading
  let held: ReplyClip | null = null; // the clip paused by talking over it, until his words show whether to resume or cut
  let replyOut: ReplyOut | null = null; // where replies leave the page (the loopback while talk-over is on)
  const fresh = () => ({ ticks: 0, maxProb: 0, voiced: 0, step: "none" as ReplyStep });
  let sum = fresh(); // this reply's talk-over summary
  const said = new Map<string, string>(); // clip id -> its words, for the echo check
  let saying: string[] = []; // the words of the reply played so far
  let cutText: string | null = null; // the words of the reply the owner talked over: a transcript that is mostly them is echo
  let interrupted = false; // the next message says the owner cut the spoken reply short
  let named = false; // a clip naming its manager was seen: this host names them all, so an unnamed clip (a notice) is not a reply
  const queue = new ClipQueue(); // this manager's reply clips in turn order (voice.queue.ts)
  let ahead: ReplyClip | null = null; // the next clip, fetched and decoded while one plays
  let startedAt = 0, quietSince = 0, thinkAt = 0, errors = 0, sendFails = 0;
  let overAt: number | null = null, sawWorking = false, wasOn: boolean | null = null, floor: number | null = null;
  let replyDue = false; // the owner's words were sent and the manager's turn on them runs: listening then adds to them, without a tone
  let left: number | null = null; // the pause countdown on screen
  let cues: CuePrefs = DEFAULT_CUE_PREFS;

  const go = (s: ConvState) => { state = s; d.onState(s); };
  const countdown = (n: number | null) => { if (n !== left) { left = n; d.onPause?.(n); } };
  const live = () => state !== "off";
  /** After an await: this session (`g`) was stopped, or stopped and started again. */
  const stale = (g: number) => g !== gen || !live() || !ctx;
  // "manager jeda" or Pause: only a short resume phrase is listened for (conversation.control.ts).
  const paused = createPauseControl({ gen: () => gen, stale, live, state: () => state, closeMic, listen, restart });

  // Timeslices: a server preview can send what was recorded so far.
  const record = (m: Pick<Mic, "stream"> & Partial<Mic>): Mic => recordOn(m, d.onLive ? LIVE_FALLBACK.sliceMs : undefined, (b) => preview?.add(b), floor);
  const cue = (name: CueName): Promise<void> => (ctx ? playCueSound(ctx, name, cueChoiceOf(cues, name)) : Promise.resolve());

  /** Releases the mic; with `keep`, resolves to what was recorded. */
  function closeMic(keep: boolean): Promise<Clip | null> {
    turn++;
    countdown(null);
    liveWords = preview?.stop() ?? "";
    preview = null;
    if (!keep) d.onLive?.("");
    const m = mic;
    mic = null;
    if (!m) return Promise.resolve(null);
    floor = m.vad.floor();
    return releaseMic(m, keep);
  }

  /** Opens the mic for the owner's turn; `sound` plays a cue first: "turn" when the turn really changed (start, or the reply is over; not
   *  a retry, nor while a reply is due: then the owner adds to what was sent), "pause" or "resume" when the owner paused or resumed.
   *  While paused the mic listens only for a resume phrase, with no "your turn" tone and no live words. */
  async function listen(sound: CueName | null = null): Promise<void> {
    if (!live() || !ctx || playing) return;
    if (queue.pending()) return playNext();
    if (sound === "turn") replyDue = false;
    const s: ConvState = paused.on ? "paused" : replyDue ? "adding" : "listening";
    go(s);
    quietSince = Date.now();
    const my = ++turn;
    heard = "";
    heardAt = null;
    if (sound && !(paused.on && sound === "turn")) {
      await cue(sound); // ended before the mic opens so it is neither recorded nor heard as speech
      if (my !== turn || state !== s || !ctx) return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      if (my === turn) end(micError(err));
      return;
    }
    if (!keepStream(stream, () => my !== turn || state !== s || !ctx) || !ctx) return;
    mic = record(levelOf(ctx, stream));
    // The mic was unplugged or the system took it (iOS): end now instead of waiting out the quiet limit.
    stream.getAudioTracks().forEach((t) => { t.onended = () => { if (my === turn) end(MIC_SAY.failed); }; });
    return startPreview(my);
  }

  /** Starts the live words of listening turn `my` on the open mic (not while paused, nor when the owner turned them off). */
  async function startPreview(my: number): Promise<void> {
    const l = d.onLive && !paused.on ? await liveFromSettings() : null;
    const m = mic;
    if (!l || my !== turn || !m) return; // the mic may have closed meanwhile: then nothing starts
    preview = startConvLive({ browser: l, chunks: m.chunks, type: m.rec.mimeType || "audio/webm", recAt: () => m.recAt, send: previewSend,
      onText: (t) => { if (my === turn) { heard = t; heardAt = Date.now(); } d.onLive?.(t); }, onReason: (line) => d.onNote(line, null) });
    if ((state as ConvState) === "hearing") preview.speech(); // speech began while the settings were read
  }

  async function finishTurn(): Promise<void> {
    const g = gen;
    go("transcribing");
    const echo = cutText; // this turn began by talking over a reply: its words may be that reply's echo
    cutText = null;
    const clip = await closeMic(true);
    const words = liveWords; // what the browser heard while the clip was recorded (a preview; the server's text wins)
    if (stale(g)) return;
    // Nothing of his own: a reply paused by talking over it was a false interruption and plays on, else the turn listens again.
    const again = (): Promise<void> => (held ? resumeReply() : listen());
    if (!clip || clip.heard < CONV.MIN_SPEECH_MS) { d.onLive?.(""); return again(); }
    if (!held && !pauseWords(words)) void cue("sent"); // a real turn: the mic is closed, so the tone is not recorded
    const out = await transcribe(clip);
    if (stale(g)) return;
    go("sending"); // written down (or failed): from here the words go out, or the turn listens again
    if ("error" in out) {
      if (out.code === "no-key") return end(MIC_SAY.noKey, SPEECH_SETTINGS_HREF);
      if (out.code === "silence") { d.onLive?.(""); return again(); }
      if (!words.trim()) {
        confirmCut(); // he said something that could not be written down: the reply stays cut
        if (out.error === CONV_SAY.slow) { d.onNote(CONV_SAY.slow, null); return listen(); } // a slow service is no reason to end the talk
        if (++errors >= 2) return end(CONV_SAY.errors);
        d.onNote(out.error, null);
        return listen();
      }
    } else errors = 0;
    const text = finalWords(out, words) ?? "";
    if (!text) { d.onLive?.(""); return again(); }
    d.onLive?.("");
    if (echo && echoOf(text, echo)) return again(); // the reply heard back through the speakers, not the owner: dropped
    confirmCut(); // his own words: the paused reply is cut, the host told, and this message is marked
    if (endWords(text)) return end(CONV_SAY.words);
    if (pauseWords(text)) return paused.pause(); // never sent
    const message = interrupted ? `${text}\n\n${INTERRUPT_MARK}` : text;
    const ok = await Promise.resolve(d.send(message)).catch((err: unknown) => { warn(`sending to ${d.managerId} failed`)(err); return false; });
    if (stale(g)) return;
    if (ok === false || (typeof ok === "object" && ok !== null)) {
      // One failed send does not end the talk (the sender keeps the words): listen on with the reason; a second in a row ends it.
      const why = typeof ok === "object" ? ok.failed : "";
      if (++sendFails >= 2) return end(why ? `${CONV_SAY.notSent} ${why}` : CONV_SAY.notSent);
      d.onNote(why ? `${SEND_FAILED} ${why}` : SEND_FAILED, null);
      interrupted = false;
      return listen();
    }
    sendFails = 0;
    interrupted = false;
    queue.settle(d.managerId); // the reply heard before is done with: only a new turn's end counts now
    think(false, true); // listens on for more (no tone: the turn has not changed), or plays a reply that came meanwhile
  }

  /** The manager's turn runs; `open` keeps the mic open for the owner's additions until its reply starts playing. */
  function think(working: boolean, open = false): void {
    thinkAt = Date.now();
    overAt = null;
    sawWorking = working;
    replyDue = true;
    if (open) void listen();
    else go("thinking");
  }

  /** The manager's turn ended with nothing spoken (or never started). */
  function overdue(now: number): boolean {
    if (d.working()) { sawWorking = true; overAt = null; return false; }
    if (!sawWorking && now - thinkAt < CONV.REPLY_START_MS) return false;
    overAt ??= now;
    return now - overAt >= CONV.REPLY_WAIT_MS;
  }

  /** Sends the turn now instead of waiting out the pause. */
  function sendNow(): void {
    if (state === "hearing") void finishTurn();
  }

  /** Fetches and decodes the next ready clip; null when none is ready. */
  function load(): typeof ahead {
    const id = queue.next(Date.now());
    const c = ctx;
    return id === null || !c ? null : { id, audio: loadClip(id, c, () => ctx) };
  }

  /** Runs `fn` after `ms` in place of whatever was waiting (one pending step at a time). */
  function later(fn: () => void, ms: number): void {
    if (wait) clearTimeout(wait);
    wait = setTimeout(() => { wait = null; fn(); }, ms);
  }

  /** Plays the next ready clip; `from` is a paused clip playing on from its `at`. */
  async function playNext(from: ReplyClip | null = null): Promise<void> {
    if (playing || !live() || !ctx) return;
    const next = from ?? ahead ?? load();
    if (!from) ahead = null;
    if (!next) return idle();
    const g = gen, k = cuts;
    playing = true;
    cur = next;
    go("speaking");
    if (barge && !paused.on && !mic) void openBarge();
    const audio = await next.audio;
    if (stale(g) || !ctx || k !== cuts) return; // ended, or the owner cut (or paused) the reply meanwhile
    if (!audio || queue.stale(next.id)) { cur = null; playing = false; return playNext(); } // skipped: gone, unreadable, or of a turn a newer one cut short
    ahead ??= load();
    if (!from) saying = [...saying, said.get(next.id) ?? ""].slice(-3);
    play = playClip(ctx, audio, () => { play = null; cur = null; playing = false; void playNext(); }, next.id, next.at ?? 0);
    play.volume(vol);
  }

  /** Sends replies through the loopback (the echo canceller's reference) once the audio runs; closed again if the session ended. */
  async function openOut(g: number): Promise<void> {
    const c = ctx;
    if (stale(g) || !c || typeof Audio !== "function") return;
    const o = await createReplyOut(c, new Audio());
    if (stale(g)) return o.close();
    replyOut = o;
  }

  /** Keeps a mic open while the reply plays, for talking over it; a refused mic only means no talk-over this time. */
  async function openBarge(): Promise<void> {
    const my = ++turn;
    let stream: MediaStream;
    try {
      stream = await bargeStream();
    } catch (err) {
      warn("the mic could not stay open while the reply plays")(err);
      return;
    }
    if (!keepStream(stream, () => my !== turn || state !== "speaking" || !ctx) || !ctx) return;
    mic = record(levelOf(ctx, stream));
    det = createBargeIn();
    traceInfo("open", { ...micReport(stream), out: replyOut?.mode ?? "direct" });
    // A dead or silent mic (a system-audio tap that ended, R1 of the plan) is logged; an ended one stops talk-over for this reply.
    stream.getAudioTracks().forEach((t) => {
      t.onended = () => {
        if (mic?.stream !== stream) return;
        traceInfo("mic ended", { ...micReport(stream) });
        det = null;
        void closeMic(false);
      };
      t.onmute = () => { if (mic?.stream === stream) traceInfo("mic muted", { ...micReport(stream) }); };
    });
  }

  const reach = (s: ReplyStep) => { if (STEPS.indexOf(s) > STEPS.indexOf(sum.step)) sum.step = s; };
  /** One `[barge] reply` line per reply heard with the mic open: its top speech probability, its ticks at BARGE.PROB and the furthest
   *  step (or, with no duck, the gate that held: the probability, or speech too short). */
  function report(): void {
    const s = sum;
    sum = fresh();
    if (!s.ticks) return;
    traceInfo("reply", { ticks: s.ticks, maxProb: Number(s.maxProb.toFixed(2)), voiced: s.voiced, step: s.step,
      ...(s.step === "none" ? { blocked: s.maxProb < BARGE.PROB ? "prob" : "short" } : {}) });
  }

  /** Stops the reply playing now and drops the rest of it (late clips of its turn too); the next message says it was cut short. */
  function stopReply(): void {
    interrupted = true;
    cuts++;
    report();
    play?.stop();
    play = null;
    cur = null;
    held = null;
    playing = false;
    ahead = null;
    det = null;
    vol = 1;
    saying = [];
    queue.cut();
    if (wait) clearTimeout(wait);
    wait = null;
  }

  /** One level reading while a reply plays with the mic open: the owner talking over it ducks, then cuts it. */
  function bargeTick(now: number): void {
    const m = mic;
    if (!m || !det || !ctx) return;
    const h = hear(m);
    const level = playLevel(ctx);
    const step = det.feed(h, level, m.vad.floor(), now);
    traceTick({ t: now, rms: h.rms, play: level, prob: h.prob, step });
    sum.ticks++;
    if (h.prob !== null) { sum.maxProb = Math.max(sum.maxProb, h.prob); if (h.prob >= BARGE.PROB) sum.voiced++; }
    if (step === "duck" || step === "restore") { vol = step === "duck" ? BARGE.DUCK : 1; play?.volume(vol); if (step === "duck") reach("duck"); }
    else if (step === "cut") cutIn(m, h, now);
    else if (det.idle() && now - m.recAt >= BARGE.ROLL_MS) restart(m); // keeps the pre-roll before his first word short
  }

  /** The owner talked over the reply: it pauses (kept with where it stopped, the host not told yet), and the open mic (with what it
   *  recorded since he began) is his turn, already hearing; his words then resume or cut the reply (finishTurn). Between two clips
   *  there is nothing to pause: the reply is cut at once. */
  function cutIn(m: Mic, h: Hear, now: number): void {
    cutText = saying.join(" ");
    const at = play ? play.pause() : (cur?.at ?? 0);
    const c = cur;
    if (c) {
      held = { id: c.id, audio: c.audio, at };
      reach("pause");
      cuts++; // a clip decoding for it meanwhile is not played
      play = null;
      cur = null;
      playing = false;
      det = null;
      vol = 1;
    } else stopReply();
    m.vad = createVad(m.recAt, m.vad.floor(), Math.max(m.recAt, now - BARGE.TRIGGER_MS - BARGE.CONFIRM_MS));
    m.vad.feed(h, now); // this frame was his voice: the speech so far counts toward the turn
    replyDue = false;
    quietSince = now;
    heard = "";
    heardAt = null;
    d.onNote(null, null);
    go("hearing");
    void startPreview(turn);
    if (!held) stopAllSpeech({ cut: true }); // cut at once: every other player in the tab stops too, and the host stops the reply
  }

  /** A false interruption (no words of his own): the paused reply plays on from a little before where it stopped; nothing was sent
   *  and the host was never told. */
  function resumeReply(): Promise<void> {
    const h = held!;
    held = null;
    reach("resume");
    return playNext({ ...h, at: Math.max(0, (h.at ?? 0) - BARGE.RESUME_BACK_S) });
  }

  /** His own words: the paused reply is cut for good (late clips of its turn too), every other player in the tab stops, the host stops
   *  making the rest of the reply, and his message is marked as an interruption. */
  function confirmCut(): void {
    if (!held) return;
    reach("cut");
    stopReply();
    stopAllSpeech({ cut: true });
  }

  /** This conversation's part of "stop all speech" (voice.stop.ts): a reply playing stops and the owner's turn starts; a reply paused
   *  while the owner talks is cut for good. */
  function cutHere(): boolean {
    if (held) { stopReply(); return true; } // he is already talking: his turn goes on
    if (state !== "speaking") return false;
    stopReply();
    void closeMic(false);
    void listen("turn");
    return true;
  }
  let offStop: (() => void) | null = null;

  /** Space, Esc or a tap while a reply plays: every player in the tab stops (this reply too) and the owner's turn starts. False when
   *  nothing was playing. */
  function interrupt(): boolean {
    return stopAllSpeech();
  }

  /** Nothing ready to play: a missing chunk is waited for a moment, else the reply is over for now. */
  function idle(): void {
    const ms = queue.retryIn(Date.now());
    if (ms !== null) return later(() => void playNext(), ms);
    afterPlay();
  }

  function afterPlay(): void {
    // The reply's end frame came and its last clip played: the owner's turn starts now, even while the manager still works.
    // Paused, the mic goes back to waiting for "manager lanjut" with no tone. The mic kept open for talking over it closes.
    if (mic) void closeMic(false);
    report();
    det = null;
    vol = 1;
    saying = [];
    if (!paused.on && !queue.over(d.managerId) && d.working()) return think(true);
    later(() => void listen("turn"), CONV.POST_PLAY_MS);
  }

  /** A fresh recording on the open mic keeps the clip small. */
  function restart(m: Mic): void {
    m.rec.ondataavailable = null;
    m.rec.stop();
    preview?.reset(); // a new file: its first chunk carries the header
    record(m);
  }

  function tick(): void {
    const now = Date.now();
    if (now - startedAt >= CONV.SESSION_MAX_MS) return end(CONV_SAY.session);
    if (state === "thinking" || state === "adding") {
      if (overdue(now)) { d.onNote(CONV_SAY.noReply, null); void closeMic(false); void listen("turn"); return; }
      if (state === "thinking") return;
    }
    if (state === "speaking") return bargeTick(now);
    const m = mic;
    if (m && state === "paused") return paused.tick(m, now);
    if (!m || (state !== "listening" && state !== "adding" && state !== "hearing")) return;
    // The pause that ends this turn, from the live words so far; measured before this frame, which only matters if loud (then no pause).
    const q = m.vad.quiet(now);
    const endMs = q === null ? CONV.END_SILENCE_MS : endSilenceOf(heard, heardAt, now - q);
    const r = m.vad.feed(hear(m), now, endMs);
    if (r === "speech" && state !== "hearing") { go("hearing"); d.onNote(null, null); preview?.speech(); }
    else if (r === "speech") countdown(countdownOf(m.vad.quiet(now), endMs)); // a pause counts down; more speech cancels it
    else if (r === "end" || r === "max") void finishTurn();
    else if (r === "idle") {
      // While the manager works a quiet owner is waiting, not gone: only a quiet owner's own turn ends the conversation.
      if (!replyDue && now - quietSince >= CONV.IDLE_END_MS) return end(CONV_SAY.quiet);
      restart(m);
    }
  }

  /** Takes this manager's clips (an unnamed clip while it waits or speaks only from an older host that names none). */
  function onClip(ev: VoiceEvent): boolean {
    if (!live() || (!ev.end && !isClipId(ev.id))) return false;
    if (ev.managerId !== undefined) named = true;
    if (ev.text) { said.set(ev.id, ev.text); if (said.size > SAID_MAX) said.delete(said.keys().next().value!); }
    const waiting = state === "thinking" || state === "speaking" || state === "adding" || state === "paused"; // replies play while paused
    const mine = ev.managerId !== undefined ? ev.managerId === d.managerId : !named && waiting;
    if (!mine) return false;
    if (!queue.push(ev, Date.now())) return true; // a stale turn's frame: dropped
    if (playing) { ahead ??= load(); return true; } // fetched while the current clip plays
    if (waiting) {
      // Between clips (a held gap, or the pause before listening) the next step is decided again now; an end frame with nothing left
      // to play goes straight to the owner's turn. The reply starting closes the mic the owner was adding on (nothing said yet).
      if (state === "adding" || state === "paused") void closeMic(false);
      if (wait) clearTimeout(wait);
      wait = null;
      void playNext();
    } else if (ev.end) return true;
    else if (state === "listening") { void closeMic(false); void playNext(); } // nothing said yet: the reply comes first
    return true; // hearing or sending: held until the owner's words are sent
  }

  function end(note: string | null = null, href: string | null = null): void {
    if (!live()) return;
    go("off");
    if (timer) clearInterval(timer);
    if (wait) clearTimeout(wait);
    timer = wait = null;
    void closeMic(false);
    play?.stop();
    play = null;
    playing = false;
    report();
    cur = null;
    held = null;
    det = null;
    vol = 1;
    saying = [];
    cutText = null;
    interrupted = false;
    replyDue = false;
    paused.clear();
    queue.clear();
    ahead = null;
    replyOut?.close();
    replyOut = null;
    ctx?.close().catch(warn("the audio could not be closed"));
    ctx = null;
    claimClips(null);
    offStop?.();
    offStop = null;
    setAudioSession("auto");
    setConversationOn(false);
    if (wasOn === false) putReplies(d.managerId, false).catch(warn(`voice replies of ${d.managerId} could not be turned off`));
    wasOn = null;
    d.onNote(note, href);
  }

  function start(): void {
    if (live()) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC || typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return d.onNote(CONV_SAY.unsupported, null);
    noteInput();
    ctx = new AC();
    const resumed = ctx.resume().catch(warn("the audio could not start")); // inside the click: the loopback below plays after it
    const g = ++gen;
    startedAt = Date.now();
    errors = 0;
    sendFails = 0;
    paused.clear();
    floor = null;
    d.onNote(null, null);
    go("starting");
    setConversationOn(true);
    setAudioSession("play-and-record");
    void (async () => {
      const p = await prepare(d.managerId, (note) => d.onNote(note, null), () => g === gen && state === "starting");
      if (!p) return;
      if ("end" in p) return end(p.end.text, p.end.href);
      wasOn = p.wasOn;
      cues = p.cues;
      barge = p.bargeIn;
      if (barge) void resumed.then(() => openOut(g)).catch(warn("the reply loopback could not open"));
      claimClips(onClip);
      offStop ??= addSpeechPlayer({ active: () => state === "speaking" || held !== null, stop: cutHere });
      timer = setInterval(tick, CONV.TICK_MS);
      void listen("turn");
    })();
  }

  return { start, stop: end, sendNow, interrupt, pause: paused.pause, resume: paused.resume };
}
