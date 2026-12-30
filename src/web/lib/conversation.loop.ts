import { keepStream, MIC_SAY, micError, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { claimClips, isClipId, noteInput, type VoiceEvent } from "@/lib/voice.browser.ts";
import { putReplies } from "@/lib/voice.replies.ts";
import { CONV, CONV_SAY, countdownOf, endWords, type ConvState } from "@/lib/conversation.vad.ts";
import { hear, levelOf, record as recordOn, releaseMic, transcribe, type Clip, type Mic } from "@/lib/conversation.mic.ts";
import { echoOf, INTERRUPT_MARK } from "@/lib/conversation.bargein.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { createPauseControl } from "@/lib/conversation.control.ts";
import { prepare, warn } from "@/lib/conversation.start.ts";
import { cueChoiceOf, DEFAULT_CUE_PREFS, type CuePrefs } from "@/lib/cue.options.ts";
import type { CueName } from "@/lib/cue.sets.ts";
import { setConversationOn } from "@/lib/conversation.lock.ts";
import { createBarge, type ReplyClip } from "@/lib/conversation.barge.loop.ts";
import { clipQueued, endTalkClips } from "@/lib/voice.given.ts";
import { ClipQueue } from "@/lib/voice.queue.ts";
import { finalWords } from "@/lib/live.transcript.ts";
import { LIVE_FALLBACK, type LivePreview } from "@/lib/live.fallback.ts";
import { startConvLive } from "@/lib/conversation.live.ts";
import { setAudioSession, watchPage } from "@/lib/conversation.page.ts";
import { endSilenceOf } from "@/lib/conversation.endpoint.ts";
import { createQuickTurns } from "@/lib/conversation.quick.turn.ts";
import { playCueSound } from "@/lib/conversation.cue.ts";
import { addSpeechPlayer, speechChanged, stopAllSpeech } from "@/lib/voice.stop.ts";

// The conversation mic (docs/plans/conversation-mic-t756.md): listen until the owner stops talking, write it down and send it, wait for the
// manager, play its spoken reply in this tab, listen again, until the owner turns it off. The mic is closed while the reply plays (iOS sends
// playback to the earpiece while a mic is live) and opened again for each listening turn. Replies play through one AudioContext made in the
// start click, which is what unlocks sound in Safari. A turn ends after a 3 s pause, 1.5 s after a finished sentence (T-827) (counted down on screen, or sent at once with sendNow);
// while the manager works on it the mic stays open ("adding"), and anything more the owner says goes as another message (T-819).
// "manager jeda" pauses it (T-833, conversation.pause.ts): nothing is sent, only short clips are written down until "manager lanjut".
// With "Interrupt by talking" on (the default, T-877, conversation.barge.loop.ts) the reply plays through a loopback peer connection and the
// mic stays open while it plays: a voice ducks the reply, a voice that keeps its level pauses it, and his words become the next turn. Only
// words of his own (not empty, not the reply's echo) cut the reply, tell the host and mark the message; otherwise the reply resumes.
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

/** Clip words remembered for the echo check: as many as can wait to be played (an hour of sentences, voice.clips.ts). */
export const SAID_MAX = 1000;

/** One conversation for one manager. `start()` must run inside the click; `stop(note)` ends it from any state; `sendNow()` ends a pause
 *  in speech; `pause()` stops sending like "manager jeda", `resume()` listens again. */
export function createConversation(d: ConvDeps) {
  let state: ConvState = "off";
  let gen = 0; // one per start: a late answer from an ended session is ignored
  let turn = 0; // one per mic open or close: a late mic grant for an old turn is dropped
  let ctx: AudioContext | null = null;
  let mic: Mic | null = null;
  let preview: LivePreview | null = null; // the live preview of this listening turn (browser, else the server once speech starts)
  let liveWords = "", liveFinal: Promise<string | null> | undefined; // its words when the mic closed
  let heard = "", heardAt: number | null = null; // the latest live words of this turn and when they came (conversation.endpoint.ts)
  let timer: ReturnType<typeof setInterval> | null = null;
  let barge = true; // "Interrupt by talking" (read at start)
  let named = false; // a clip naming its manager was seen: this host names them all, so an unnamed clip (a notice) is not a reply
  const queue = new ClipQueue(); // this manager's reply clips in turn order (voice.queue.ts)
  let startedAt = 0, quietSince = 0, thinkAt = 0, errors = 0, sendFails = 0;
  let overAt: number | null = null, sawWorking = false, wasOn: boolean | null = null, floor: number | null = null;
  let replyDue = false; // the owner's words were sent and the manager's turn on them runs: listening then adds to them, without a tone
  let left: number | null = null; // the pause countdown on screen
  let cues: CuePrefs = DEFAULT_CUE_PREFS;

  let hushed = false; // the owner paused the voice (voice.stop.ts): no reply starts until he goes on
  let parked: ReplyClip | null = null; // the clip that was still loading when he paused

  const go = (s: ConvState) => { state = s; d.onState(s); speechChanged(); };
  const countdown = (n: number | null) => { if (n !== left) { left = n; d.onPause?.(n); } };
  const live = () => state !== "off";
  /** After an await: this session (`g`) was stopped, or stopped and started again. */
  const stale = (g: number) => g !== gen || !live() || !ctx;
  // "manager jeda" or Pause: only a short resume phrase is listened for (conversation.control.ts).
  const paused = createPauseControl({ gen: () => gen, stale, live, state: () => state, closeMic, listen, restart });

  // Timeslices: a server preview can send what was recorded so far.
  const record = (m: Pick<Mic, "stream"> & Partial<Mic>): Mic => recordOn(m, d.onLive ? LIVE_FALLBACK.sliceMs : undefined, (b) => preview?.add(b), floor);
  const cue = (name: CueName): Promise<void> => (ctx ? playCueSound(ctx, name, cueChoiceOf(cues, name)) : Promise.resolve());
  // Quick answers (T-2373): early question while he speaks; a say or steps end his turn at once.
  const quick = createQuickTurns({ managerId: d.managerId, cut: () => sendNow(), send: d.send, sent: orderSent });
  // Replies: playing the clips and the talk-over wiring (conversation.barge.loop.ts); `r` is the reply's own state.
  const b = createBarge({
    managerId: d.managerId, queue, ctx: () => ctx, mic: () => mic, setMic: (m) => { mic = m; }, state: () => state, go, live, stale, gen: () => gen,
    nextTurn: () => ++turn, turn: () => turn, barge: () => barge, paused: () => paused.on, working: d.working, note: (n) => d.onNote(n, null),
    record, closeMic, restart, listen, startPreview, think,
    hearing: (now) => { quick.speech(); replyDue = false; quietSince = now; heard = ""; heardAt = null; d.onNote(null, null); go("hearing"); },
  });
  const r = b.r;

  /** Releases the mic; with `keep`, resolves to what was recorded. */
  function closeMic(keep: boolean): Promise<Clip | null> {
    turn++;
    countdown(null);
    liveWords = preview?.stop() ?? "";
    liveFinal = preview?.final();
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
    if (!live() || !ctx || r.playing) return;
    if (queue.pending() && !hushed) return b.playNext();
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
    if (!d.onLive || paused.on) return;
    const p = await startConvLive({ mic: () => (my === turn ? mic : null), // the mic may have closed meanwhile: then nothing starts
      onText: (t) => {
        if (my === turn && quick.heard(t) === "stop") { void closeMic(false); void (r.held ? b.resumeReply() : listen()); return; }
        if (my === turn) { heard = t; heardAt = Date.now(); }
        d.onLive?.(t);
      }, onReason: (line) => d.onNote(line, null) });
    if (my !== turn) p?.stop();
    if (!p || my !== turn) return;
    preview = p;
    if ((state as ConvState) === "hearing") preview.speech(); // speech began while the settings were read
  }

  async function finishTurn(): Promise<void> {
    const g = gen;
    go("transcribing");
    const echo = r.cutText; // this turn began by talking over a reply: its words may be that reply's echo
    r.cutText = null;
    const clip = await closeMic(true);
    const words = liveWords; // what the browser heard while the clip was recorded (a preview; the server's text wins)
    if (stale(g)) return;
    // Nothing of his own: a reply paused by talking over it was a false interruption and plays on, else the turn listens again.
    const again = (): Promise<void> => (r.held ? b.resumeReply() : listen());
    if (!clip || clip.heard < CONV.MIN_SPEECH_MS) { d.onLive?.(""); return again(); }
    if (!r.held && !pauseWords(words)) void cue("sent"); // a real turn: the mic is closed, so the tone is not recorded
    const order = quick.order();
    if (order !== undefined) {
      b.confirmCut(); // steps run already: listen again at once, the words are written down meanwhile in case they must go out
      const final = liveFinal;
      quick.hold(order, (async () => { const s = await final; const text = finalWords(s ? { text: s } : await transcribe(clip), words); return text && marked(text); })()
        .catch((err: unknown) => { warn(`writing down an order to ${d.managerId} failed`)(err); return words || null; }));
      d.onLive?.("");
      return listen();
    }
    const spoken = await liveFinal; // all of it from OpenAI's live words, or null: then the clip is written down (live.words.ts)
    const out = spoken ? { text: spoken } : await transcribe(clip);
    if (stale(g)) return;
    go("sending"); // written down (or failed): from here the words go out, or the turn listens again
    if ("error" in out) {
      if (out.code === "no-key") return end(MIC_SAY.noKey, SPEECH_SETTINGS_HREF);
      if (out.code === "silence") { d.onLive?.(""); return again(); }
      if (!words.trim()) {
        b.confirmCut(); // he said something that could not be written down: the reply stays cut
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
    if (quick.heard(text) === "stop") return again(); // it stops the movement, not the conversation
    b.confirmCut(); // his own words: the paused reply is cut, the host told, and this message is marked
    if (endWords(text)) return end(CONV_SAY.words);
    if (pauseWords(text)) return paused.pause(); // never sent
    const got = await quick.take();
    if (stale(g)) return;
    if (got.order !== undefined) { quick.hold(got.order, Promise.resolve(marked(text))); return listen(); }
    const failed = await quick.send(marked(text), got.note, got.turn);
    if (stale(g)) return;
    if (failed !== null) {
      // One failed send does not end the talk (the sender keeps the words): listen on with the reason; a second in a row ends it.
      if (++sendFails >= 2) return end(failed ? `${CONV_SAY.notSent} ${failed}` : CONV_SAY.notSent);
      d.onNote(failed ? `${SEND_FAILED} ${failed}` : SEND_FAILED, null);
      return listen();
    }
    sendFails = 0;
    queue.settle(d.managerId); // the reply heard before is done with: only a new turn's end counts now
    think(false); // listens on for more (no tone: the turn has not changed), or plays a reply that came meanwhile
  }

  /** His words with the mark of a reply he talked over. */
  function marked(text: string): string {
    const message = r.interrupted ? `${text}\n\n${INTERRUPT_MARK}` : text; r.interrupted = false; return message;
  }

  /** The words of an order that was not carried out whole went out, or not; the mic may be open meanwhile, so it is left as it is. */
  function orderSent(failed: string | null): void {
    if (failed !== null) return d.onNote(failed ? `${SEND_FAILED} ${failed}` : SEND_FAILED, null);
    queue.settle(d.managerId); thinkAt = Date.now(); overAt = null; sawWorking = false; replyDue = true;
    if (state === "listening") go("adding");
  }

  /** The manager's turn runs: the mic is open for the owner's additions until its reply, or its next message, starts playing. */
  function think(working: boolean): void {
    thinkAt = Date.now();
    overAt = null;
    sawWorking = working;
    replyDue = true;
    void listen();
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

  let offStop: (() => void) | null = null;
  let offWake: (() => void) | null = null;

  /** Space, Esc or a tap while a reply plays: every player in the tab stops (this reply too) and the owner's turn starts. False when
   *  nothing was playing. */
  function interrupt(): boolean {
    return stopAllSpeech();
  }

  /** The owner paused the voice (T-1141): the reply stays where it is, with the mic closed, so silence is not taken for his turn. */
  function hush(): void {
    if (hushed || !live()) return;
    hushed = true;
    if (state !== "speaking") return; // another voice was paused: this conversation's next reply waits in the queue
    if (r.play) r.play.hold();
    else { parked = r.cur; r.cuts++; } // still loading: it does not start; or between two sentences
    r.playing = true; // nothing else plays and no turn starts
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    r.det = null;
    r.vol = 1;
    r.play?.volume(1);
    void closeMic(false);
  }

  /** Go on: the reply from the same place, with the mic open again for talking over it; or the reply that came meanwhile. */
  function unhush(): void {
    if (!hushed) return;
    hushed = false;
    const next = parked;
    parked = null;
    if (state !== "speaking") { if (queue.pending() && state !== "hearing") startReply(); return; }
    if (r.play) { r.play.go(); if (barge && !paused.on) void b.openBarge(); return; }
    r.playing = false;
    if (next) r.saying = [...r.saying, r.said.get(next.id) ?? ""].slice(-3); // its words were not noted yet (playNext does not for a clip handed to it)
    void b.playNext(next);
  }

  /** This conversation's part of "stop all speech", also of a paused reply and of one that waits for the end of a pause or of his turn (his
   *  message makes it stale, T-2345). */
  function cutReply(): boolean {
    const waited = state !== "speaking" && !r.held && queue.pending();
    hushed = false;
    parked = null;
    if (!waited) return b.cutHere();
    queue.cut();
    endTalkClips();
    return true;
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
      if (overdue(now) && !(hushed && queue.pending())) { d.onNote(CONV_SAY.noReply, null); void closeMic(false); void listen("turn"); return; }
      if (state === "thinking") return;
    }
    if (state === "speaking") return b.bargeTick(now);
    const m = mic;
    if (m && state === "paused") return paused.tick(m, now);
    if (!m || (state !== "listening" && state !== "adding" && state !== "hearing")) return;
    // The pause that ends this turn, from the live words so far; measured before this frame, which only matters if loud (then no pause).
    const q = m.vad.quiet(now);
    const endMs = q === null ? CONV.END_SILENCE_MS : endSilenceOf(heard, heardAt, now - q);
    const r = m.vad.feed(hear(m), now, endMs);
    preview?.hear(m.vad);
    if (state === "hearing" && !paused.on) quick.beat({ heard, heardAt, quiet: m.vad.quiet(now), echo: b.r.cutText });
    if (r === "speech" && state !== "hearing") { quick.speech(); go("hearing"); d.onNote(null, null); preview?.speech(); }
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
    const waiting = state === "thinking" || state === "speaking" || state === "adding" || state === "paused"; // replies play while paused
    const mine = ev.managerId !== undefined ? ev.managerId === d.managerId : !named && waiting;
    if (!mine) return false;
    if (!queue.push(ev, Date.now())) return true; // a stale turn's frame: dropped
    clipQueued(ev, "talk");
    if (ev.text) { r.said.set(ev.id, ev.text); if (r.said.size > SAID_MAX) r.said.delete(r.said.keys().next().value!); }
    if (r.playing) { r.ahead ??= b.load(); return true; } // fetched while the current clip plays
    if (hushed) { speechChanged(); return true; } // the owner paused the voice: it waits for Go on
    // Between clips (a held gap, or the pause before listening) the next step is decided again now; an end frame with nothing left
    // to play goes straight to the owner's turn.
    if (waiting || (state === "listening" && !ev.end)) startReply();
    return true; // hearing or sending: held until the owner's words are sent
  }

  /** Plays what is queued now (hearing, writing down or sending: once the owner's words are sent). The mic he was to speak or add on
   *  closes (nothing said yet). */
  function startReply(): void {
    if (state === "transcribing" || state === "sending") return;
    if (state === "listening" || state === "adding" || state === "paused") void closeMic(false);
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    void b.playNext();
  }

  function end(note: string | null = null, href: string | null = null): void {
    if (!live()) return;
    go("off");
    if (timer) clearInterval(timer);
    if (r.wait) clearTimeout(r.wait);
    timer = r.wait = null;
    void closeMic(false);
    r.play?.stop();
    r.play = null;
    r.playing = false;
    b.report();
    r.cur = null;
    r.held = null;
    r.det = null;
    r.vol = 1;
    r.saying = [];
    r.cutText = null;
    r.interrupted = false;
    replyDue = false;
    hushed = false;
    parked = null;
    paused.clear();
    queue.clear();
    quick.end();
    r.ahead = null;
    r.out?.close();
    r.out = null;
    ctx?.close().catch(warn("the audio could not be closed"));
    ctx = null;
    claimClips(null);
    offStop?.();
    offStop = null;
    offWake?.();
    offWake = null;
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
    quick.start();
    setConversationOn(true);
    setAudioSession("play-and-record");
    offWake ??= watchPage(() => ctx, () => { quietSince = Date.now(); });
    void (async () => {
      const p = await prepare(d.managerId, (note) => d.onNote(note, null), () => g === gen && state === "starting");
      if (!p) return;
      if ("end" in p) return end(p.end.text, p.end.href);
      wasOn = p.wasOn;
      cues = p.cues;
      barge = p.bargeIn;
      if (barge) void resumed.then(() => b.openOut(g)).catch(warn("the reply loopback could not open"));
      claimClips(onClip);
      offStop ??= addSpeechPlayer({ active: () => state === "speaking" || r.held !== null || (hushed && queue.pending()), stop: cutReply,
        pause: hush, resume: unhush, paused: () => hushed, who: () => d.managerId });
      timer = setInterval(tick, CONV.TICK_MS);
      void listen("turn");
    })();
  }

  return { start, stop: end, sendNow, interrupt, pause: paused.pause, resume: paused.resume };
}
