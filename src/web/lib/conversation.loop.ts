import { MIC_SAY, micError, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { claimClips, isClipId, noteInput, type VoiceEvent } from "@/lib/voice.browser.ts";
import { putReplies } from "@/lib/voice.replies.ts";
import { CONV, CONV_SAY, countdownOf, endWords, phantomThanks, type ConvState, type Span } from "@/lib/conversation.vad.ts";
import { hear, liftedOf, record as recordOn, releaseMic, transcribe, type Clip, type Mic, type MicRead } from "@/lib/conversation.mic.ts";
import { createKept } from "@/lib/conversation.kept.ts";
import { BARGE, INTERRUPT_MARK, loadBargeIn } from "@/lib/conversation.bargein.ts";
import { outcomeOf } from "@/lib/conversation.outcome.ts";
import { pauseWords } from "@/lib/conversation.pause.ts";
import { createPauseControl } from "@/lib/conversation.control.ts";
import { prepare, warn } from "@/lib/conversation.start.ts";
import { cueChoiceOf, DEFAULT_CUE_PREFS, type CuePrefs } from "@/lib/cue.options.ts";
import type { CueName } from "@/lib/cue.sets.ts";
import { setConversationOn } from "@/lib/conversation.lock.ts";
import { createBarge, newReply, type ReplyClip } from "@/lib/conversation.barge.loop.ts";
import { clipQueued, endTalkClips } from "@/lib/voice.given.ts";
import { ClipQueue, type QueuedClip } from "@/lib/voice.queue.ts";
import { finalWords } from "@/lib/live.transcript.ts";
import { LIVE_FALLBACK, type LivePreview } from "@/lib/live.fallback.ts";
import { startConvLive } from "@/lib/conversation.live.ts";
import { setAudioSession, watchPage } from "@/lib/conversation.page.ts";
import { endSilenceOf } from "@/lib/conversation.endpoint.ts";
import { createQuickTurns } from "@/lib/conversation.quick.turn.ts";
import { createVoices, type TurnVoice } from "@/lib/conversation.voice.ts";
import { addsNothing, callsName, gateOf, replaces, sendsIt } from "@/lib/conversation.gate.ts";
import { getHeld, keepHeld, sendHeld, sentSince, setHeld, type HeldRow } from "@/lib/held.client.ts";
import { goneMs, playCueSound } from "@/lib/conversation.cue.ts";
import { addSpeechPlayer, speechChanged, stopAllSpeech, whileHeTalks } from "@/lib/voice.stop.ts";

// The conversation mic (docs/plans/conversation-mic-t756.md): listen until the owner stops talking, write it down and send it, wait for the
// manager, play its spoken reply in this tab, listen again, until the owner turns it off. One microphone stays open from the first turn to
// the end (T-2593, conversation.kept.ts); each turn reads and records it anew, made louder. Only with "Interrupt by talking" off is it
// closed while the reply plays (iOS sends playback to the earpiece while a mic is live). Replies play through one AudioContext made in the
// start click, which is what unlocks sound in Safari. A turn ends after a 3 s pause, 1.5 s after a finished sentence (T-827) (counted down on screen, or sent at once with sendNow);
// while the manager works on it the mic stays open ("adding"), and anything more the owner says goes as another message (T-819).
// "manager jeda" pauses it (T-833, conversation.pause.ts): nothing is sent, only short clips are written down until "manager lanjut".
// With "Interrupt by talking" on (the default, T-877, conversation.barge.loop.ts) the reply plays through a loopback peer connection and the
// mic is read while it plays: a voice ducks the reply, a voice that keeps its level pauses it, and his words become the next turn. Only
// words of his own (not empty, not the reply's echo, not held as meant for someone else) cut the reply, tell the host and mark the message;
// otherwise the reply resumes. "Stop" over a reply stops the reply; with no reply it ends the conversation.
// `interrupt()` (Space, Esc, a tap on the companion or the subtitle bar) cuts a reply at once and listens.
// Words that are not meant for the manager are not sent (T-2469, conversation.gate.ts): they wait as the row "Heard, not sent" (held.client.ts).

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
  /** What the manager is called, for words that name it; null or absent = unknown. */
  name?: () => string | null;
}

/** The note after one failed send: the turn went back to listening; the reason follows. */
export const SEND_FAILED = "Not sent, your words are kept in the chat box.";

/** Clip words remembered for the echo check: as many as can wait to be played (an hour of sentences, voice.clips.ts). */
export const SAID_MAX = 1000;

/** After he pressed something to speak, words that begin within this of the microphone opening are his, whatever they sound like. */
export const PRESS_MS = 10_000;
/** Speech that begins within this of a reply's end may be that reply, still sounding in the room. */
export const TAIL_MS = 1_500;
/** This many words side by side make it the reply's own; fewer are said by chance. */
const TAIL_WORDS = 4;

const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether `text` holds TAIL_WORDS words that stand in `tail` in the same order, side by side. */
function repeatsTail(text: string, tail: string): boolean {
  const said = wordsOf(text), last = ` ${wordsOf(tail).join(" ")} `;
  return said.some((_, i) => i + TAIL_WORDS <= said.length && last.includes(` ${said.slice(i, i + TAIL_WORDS).join(" ")} `));
}

/** One conversation for one manager. `start()` must run inside the click; `stop(note)` ends it from any state; `sendNow()` ends a pause
 *  in speech; `pause()` stops sending like "manager jeda", `resume()` listens again; `togglePause()` and `forMe()` are for the keys. */
export function createConversation(d: ConvDeps) {
  let state: ConvState = "off";
  let gen = 0; // one per start: a late answer from an ended session is ignored
  let turn = 0; // one per mic open or close: a late mic grant for an old turn is dropped
  let ctx: AudioContext | null = null;
  let mic: Mic | null = null;
  let preview: LivePreview | null = null; // the live preview of this listening turn (browser, else the server once speech starts)
  let liveWords = "", liveFinal: Promise<string | null> | undefined; // its words when the mic closed
  let heard = "", heardAt: number | null = null; // the latest live words of this turn and when they came (conversation.endpoint.ts)
  let shown = ""; // the live words on screen
  let liveSeen = false; // live words have come in this conversation: a sound that brings none is then probably not speech
  let timer: ReturnType<typeof setInterval> | null = null;
  let barge = true; // "Interrupt by talking" of the reply that plays, or of the last one
  let bargeRead = true; // the setting as last read (at start, then with each sent turn): the next reply takes it
  let named = false; // a clip naming its manager was seen: this host names them all, so an unnamed clip (a notice) is not a reply
  const queue = new ClipQueue(); // this manager's reply clips in turn order (voice.queue.ts)
  let startedAt = 0, quietSince = 0, thinkAt = 0, errors = 0, sendFails = 0;
  let overAt: number | null = null, sawWorking = false, wasOn: boolean | null = null;
  const kept = createKept();
  // The room's noise, carried from one detector to the next: in his turn it is measured on the louder sound, over a reply on the raw one.
  const floor = { lifted: null as number | null, raw: null as number | null };
  let cueEnd = 0, replyEnd = 0; // when the page's last cue ends, and when a clip of the reply last did
  let deafTo = 0; // until when the detector of this turn or reply hears nothing
  let replyDue = false; // the owner's words were sent and the manager's turn on them runs: listening then adds to them, without a tone
  let left: number | null = null; // the pause countdown on screen
  let cues: CuePrefs = DEFAULT_CUE_PREFS;

  let press: { until: number | null } | null = null; // he pressed to speak and no words used it up yet; `until` is set once the mic is open
  let pressed = false; // the turn being spoken is his by a press: with a clear voice in it, it is sent without a verdict
  let tapped = false; // he sent the turn being spoken himself (sendNow): it needs neither
  let holding = false; // he holds the key that says "this is for the manager" (forMe): only letting go ends the turn
  let pressing = false; // that key goes down just now: it cuts what is spoken, not a reply that waits for his turn
  let tail: string | null = null; // the last words of a reply that ended just before this turn began
  let spokeAt = 0; // when the turn being spoken began
  let pausedAt = 0; // since when a reply may wait for it
  let holdAt = 0; // when its words so far are judged next, while a reply waits for them
  let opened = false; // it began before it paused the reply, so its live words lack their beginning
  let waits: { row: HeldRow; voice: TurnVoice | null } | null = null; // the row this conversation made last, and whose words it has

  let hushed = false; // the owner paused the voice (voice.stop.ts): no reply starts until he goes on
  let parked: ReplyClip | null = null; // the clip to go on with: it was still loading when he paused, or a voice had paused it before

  // Every end of his turn comes through here, so the held row's clock can't stay stopped.
  const go = (s: ConvState) => { state = s; keepHeld("speech", s === "hearing" || s === "transcribing" || s === "sending"); d.onState(s); speechChanged(); };
  const countdown = (n: number | null) => { if (n !== left) { left = n; d.onPause?.(n); } };
  const live = () => state !== "off";
  /** After an await: this session (`g`) was stopped, or stopped and started again. */
  const stale = (g: number) => g !== gen || !live() || !ctx;
  // "manager jeda" or Pause: only a short resume phrase is listened for (conversation.control.ts).
  const paused = createPauseControl({ gen: () => gen, stale, live, state: () => state, closeMic, listen, restart,
    talkOver: (on) => { if (!on) b.shut(); else if (barge && !hushed && !mic) void b.openBarge(); } });

  // Timeslices: a server preview can send what was recorded so far.
  const record = (m: MicRead & Partial<Mic>): Mic => {
    voices.mic(m.real);
    // The room still has the end of that sound: his words in it are recorded all the same. Over a reply only a cue counts, for the reply
    // itself is told from his voice by the duck, and he may talk over it from one sentence to the next.
    deafTo = (state === "speaking" ? cueEnd : Math.max(cueEnd, replyEnd)) + (ctx ? goneMs(ctx) : 0);
    return recordOn(m, d.onLive ? LIVE_FALLBACK.sliceMs : undefined, (b) => preview?.add(b), m.room ? floor.lifted : floor.raw);
  };
  const cue = (name: CueName): Promise<void> => (ctx ? playCueSound(ctx, name, cueChoiceOf(cues, name), (at) => { cueEnd = at; }) : Promise.resolve());
  /** A turn of his goes out: the setting is read again for the reply to it, which does not wait for the answer. */
  function readBarge(): void {
    const g = gen;
    void loadBargeIn(Date.now(), bargeRead).then((on) => { if (!stale(g)) bargeRead = on; }).catch(warn("the interrupt-by-talking setting was not taken over"));
  }
  const sentTone = (): Promise<void> => { readBarge(); return cue("sent"); };
  // Quick answers (T-2373): early question while he speaks; a say or steps end his turn at once.
  const quick = createQuickTurns({ managerId: d.managerId, cut: endTurn, send: d.send, sent: orderSent, otherMs: () => voices.otherMs() });
  const voices = createVoices(); // whose voice is heard (conversation.voice.ts)
  let whose = voices.begin(false); // the voice of the turn being spoken
  // Replies: playing the clips and the talk-over wiring (conversation.barge.loop.ts); `r` is the reply's own state.
  const b = createBarge({
    managerId: d.managerId, queue, ctx: () => ctx, kept, mic: () => mic, setMic: (m) => { mic = m; }, state: () => state, go, live, stale, gen: () => gen,
    nextTurn: () => ++turn, turn: () => turn, barge: () => barge, takeBarge: () => barge !== (barge = bargeRead), paused: () => paused.on, working: d.working, note: (n) => d.onNote(n, null),
    record, closeMic, restart, listen, startPreview, think, row: holdBack, rowed: () => rowText() !== null,
    sendRow: () => sendHeld(d.managerId), pause: () => paused.pause(), plays: voices.plays, sounded: () => { replyEnd = Date.now(); },
    atBar: voices.atBar,
    hearing: (now, underBar, his) => {
      began(underBar);
      if (underBar) { pausedAt = now; holdAt = now + BARGE.HOLD_MAX_MS; }
      if (his) whose.hear(his);
      quick.speech(); replyDue = false; quietSince = now; heard = shown = ""; heardAt = null; d.onNote(null, null); go("hearing");
    },
  });
  const r = b.r;

  /** Ends this turn's reading and recording, the microphone stays open; with `keep`, resolves to what was recorded; `only`: cut to this speech. */
  function closeMic(keep: boolean, only: Span[] | null = null): Promise<Clip | null> {
    turn++;
    countdown(null);
    liveWords = preview?.stop() ?? "";
    liveFinal = preview?.final();
    preview = null;
    if (!keep) d.onLive?.("");
    const m = mic;
    mic = null;
    kept.free();
    if (!m) return Promise.resolve(null);
    floor.raw = (m.room ?? m.vad).floor();
    if (m.room) floor.lifted = m.vad.floor();
    return releaseMic(m, keep, only ?? undefined);
  }

  /** Reads and records the mic for the owner's turn, opened when it is not yet; `sound` plays a cue first: "turn" when the turn really changed (start, or the reply is over; not
   *  a retry, nor while a reply is due: then the owner adds to what was sent), "pause" or "resume" when the owner paused or resumed; none
   *  while he holds the key that says "this is for the manager".
   *  While paused the mic listens only for a resume phrase, with no "your turn" tone and no live words. */
  async function listen(sound: CueName | null = null): Promise<void> {
    if (!live() || !ctx || r.playing) return;
    if (queue.pending() && !hushed && !holding) return b.playNext();
    if (sound === "turn") replyDue = false;
    if (mic) void closeMic(false); // he paused while a turn waited for its verdict or its send: that one would record on unseen
    go(paused.on ? "paused" : replyDue ? "adding" : "listening");
    quietSince = Date.now();
    const my = ++turn;
    // The turn number alone says so: "listening" may become "adding" meanwhile, when words of his go out.
    const wanted = () => my === turn && ctx !== null;
    heard = shown = "";
    heardAt = null;
    r.cutText = null; // this turn does not begin over a reply
    if (sound && !holding && !(paused.on && sound === "turn")) { // with the key down he speaks already
      await cue(sound); // ended before the turn begins
      if (!wanted()) return;
    }
    try {
      const stream = await kept.open();
      if (!wanted()) return;
      mic = record(liftedOf(ctx, stream, floor.raw));
    } catch (err) {
      if (wanted()) end(micError(err));
      return;
    }
    if (press && !paused.on) press.until ??= Date.now() + PRESS_MS;
    // The mic was unplugged or the system took it (iOS): end now instead of waiting out the quiet limit.
    kept.use({ ended: () => end(MIC_SAY.failed) });
    return startPreview(my);
  }

  /** Starts the live words of listening turn `my` on the open mic (not while paused, nor when the owner turned them off). */
  async function startPreview(my: number): Promise<void> {
    if (!d.onLive || paused.on) return;
    const p = await startConvLive({ mic: () => (my === turn ? mic : null), // the mic may have closed meanwhile: then nothing starts
      onText: (t) => {
        if (my === turn && quick.heard(t) === "stop") { press = null; b.confirmCut(); void closeMic(false); void listen(); return; }
        if (my === turn) { heard = t; heardAt = Date.now(); if (t.trim()) liveSeen = true; }
        d.onLive?.(shown = my === turn ? liveNow() : t);
      }, onReason: (line) => d.onNote(line, null) });
    if (my !== turn) p?.stop();
    if (!p || my !== turn) return;
    preview = p;
    if ((state as ConvState) === "hearing") preview.speech(); // speech began while the settings were read
  }

  /** The live words that count: a thanks nobody said does not, unless he holds the key over one. */
  const liveNow = (): string => (mic && phantomThanks(heard, mic.vad.clear(), holding) ? "" : heard);

  /** His turn begins on the open mic: whether a press makes it his, and whether a reply may still be sounding. `underBar`: it began while
   *  the reply was kept from pausing. */
  function began(underBar = false): void {
    const from = spokeAt = pausedAt = mic?.vad.segments()[0]?.from ?? Date.now();
    opened = underBar;
    pressed = press !== null && press.until !== null && from <= press.until;
    tapped = holding;
    holdAt = from + BARGE.HOLD_MAX_MS;
    tail = r.ended && from - r.ended.at <= TAIL_MS ? r.ended.words : null;
    whose = voices.begin(tail !== null || r.cutText !== null, underBar);
  }

  /** The words that wait in this chat's row. */
  function rowText(): string | null {
    const held = getHeld();
    return held?.managerId === d.managerId ? held.text : null;
  }

  /** He says to send the row. Its words said again do not: a friend who did not hear repeats himself too, so those are judged. */
  const sendsRow = (text: string): boolean => rowText() !== null && sendsIt(text);

  /** The row went out (by its Send) after the turn that began at `since`: these words of it only say so again. */
  function alreadyOut(text: string, since: number): boolean {
    const out = sentSince(d.managerId, since);
    return out !== null && addsNothing(text, out);
  }

  /** The turn said the row's words again, maybe corrected, and they became its message or its order: the old ones must not go out too. */
  function clearRepeated(text: string): void {
    const row = rowText();
    if (row !== null && replaces(text, row)) setHeld(null);
  }

  /** The words an order carries, to be sent if it is not done whole; null when the row's Send took them out already. */
  function forOrder(text: string, since: number): string | null {
    if (alreadyOut(text, since)) return null;
    clearRepeated(text);
    return marked(text);
  }

  /** Keeps `text`, said in session `g`, on the screen instead of sending it. Its Send works on after that session ended, but then only
   *  the words go out. `voice`: whose words they are. */
  function holdBack(text: string, g: number, voice: TurnVoice | null = null): void {
    const words = withMark(text);
    const mine = () => g === gen && live();
    const row: HeldRow = { managerId: d.managerId, text, at: Date.now(), send: () => void (async () => {
      if (waits?.row === row) waits.voice?.claimed(); // through `waits`, so an ended conversation's row leads to no print
      if (mine()) r.interrupted = false; // these words carry the mark
      if (live()) readBarge();
      const failed = await quick.send(words);
      if (mine()) orderSent(failed);
      else if (failed !== null) notSent(failed);
    })() };
    waits = mine() ? { row, voice } : null;
    setHeld(row);
  }

  /** Another voice's words must not take the place of his, which wait in the row; `w`: what is known of that row. */
  const keepsRow = (voice: TurnVoice, w: typeof waits): boolean =>
    voice.who() === "other" && rowText() !== null && !(w?.row === getHeld() && w.voice?.who() === "other");

  async function finishTurn(): Promise<void> {
    const g = gen, last = tail, since = spokeAt, byHand = tapped, voice = whose, waited = waits;
    const used = press; // one made from here on is for his next words
    const usePress = () => { if (press === used) press = null; };
    go("transcribing");
    const echo = r.cutText; // this turn began by talking over a reply: its words may be that reply's echo
    r.cutText = null;
    r.quiet = mic?.vad.quiet(Date.now()) ?? Infinity;
    const clear = r.clear = mic?.vad.clear() ?? null;
    const only = voice.his(mic?.vad.segments() ?? []); // without the TV before and after him
    const partly = opened || only !== null; // the live words are not just his, or not all of his
    const clip = await closeMic(true, only); // null: the mic was lost, and only the live words are left
    const final = partly ? null : liveFinal;
    const words = liveWords; // what the browser heard while the clip was recorded (a preview; the server's text wins)
    if (stale(g)) return;
    // Nothing of his own: a reply paused by a voice over it plays on (once he goes on, if he paused all voices), else the turn listens again.
    const again = async (): Promise<void> => {
      if (!r.held) return listen();
      if (!hushed) return b.resumeReply();
      parked = b.takeHeld();
      r.playing = true; // nothing else plays and no turn starts, as in hush
      go("speaking");
    };
    // Too short to be speech, unless a clear voice or live words say it is ("Ya."). Without the model the length alone decides.
    const said = clear !== null && (clear >= CONV.CLEAR_MS || words.trim() !== "");
    const sure = byHand && !phantomThanks(words, clear, byHand) ? words.trim() : ""; // he sent what he saw: it goes out whatever the clip says
    if (!sure && (clip ? clip.heard < CONV.MIN_SPEECH_MS && !said : !words.trim())) { d.onLive?.(""); return again(); }
    const byPress = byHand || (pressed && (clear === null || clear >= CONV.CLEAR_MS)); // a sound without a clear voice may not be him
    if (clip) voice.over(clip, byPress); // nothing below waits for it
    const written = async () => (clip ? transcribe(clip, r.held !== null) : { text: words });
    // The "sent" tone plays only when words go out or an order runs. Nothing waits for it but the mic, so it is not recorded.
    const order = quick.order();
    if (order !== undefined) {
      usePress();
      voice.sent();
      const tone = sentTone();
      b.confirmCut(); // steps run already: listen again at once, the words are written down meanwhile in case they must go out
      quick.hold(order, (async () => { const s = await final; const text = finalWords(s ? { text: s } : await written(), words); return text && forOrder(text, since); })()
        .catch((err: unknown) => { warn(`writing down an order to ${d.managerId} failed`)(err); return words || null; }));
      d.onLive?.("");
      await tone;
      return stale(g) ? undefined : listen();
    }
    const spoken = await final; // all of it from OpenAI's live words, or null: then the clip is written down (live.words.ts)
    const out = spoken ? { text: spoken } : await written();
    if (stale(g)) return;
    go("sending"); // written down (or failed): from here the words go out, or the turn listens again
    if ("error" in out) {
      if (out.code === "no-key" && !sure) return end(MIC_SAY.noKey, SPEECH_SETTINGS_HREF);
      if (out.code === "silence" && !sure) { d.onLive?.(""); return again(); }
      if (!words.trim()) {
        if (r.held) { if ((clear ?? 0) >= CONV.CLEAR_MS) d.onNote(out.error, null); return again(); } // a tone must not cost him the reply
        if (out.error === CONV_SAY.slow) { d.onNote(CONV_SAY.slow, null); return listen(); } // a slow service is no reason to end the talk
        if (++errors >= 2) return end(CONV_SAY.errors);
        d.onNote(out.error, null);
        return listen();
      }
    } else errors = 0;
    let text = finalWords(out, words) ?? "";
    // A thanks nobody said is no words at all, and leaves the press for his own. Other live words that it replaced still count.
    if (phantomThanks(text, clear, byHand)) text = partly || phantomThanks(words, clear, byHand) || text.toLowerCase().startsWith(words.trim().toLowerCase()) ? "" : words.trim();
    text ||= sure;
    if (!text) { d.onLive?.(""); return again(); }
    d.onLive?.("");
    // confirmCut: his own words cut the paused reply, the host is told, and the message is marked. Held words cut nothing.
    // "Stop" over a reply stops the reply, not the conversation.
    const over = echo === null ? "turn" : outcomeOf({ text, clear, said: [echo], brief: false });
    if (over === "stop") { usePress(); quick.heard(text); b.confirmCut(); return listen(); }
    if (over === "on" && !byHand) return again();
    usePress(); // words of his use the press up
    if (quick.heard(text) === "stop") { b.confirmCut(); return listen(); } // it stops the movement and the reply, not the conversation
    if (endWords(text)) return end(CONV_SAY.words);
    if (pauseWords(text)) { b.confirmCut(); return paused.pause(); } // never sent
    // Only he can tell: the manager's own voice, or he repeats it on purpose; or live words that are not just what he said.
    const own = (last !== null && repeatsTail(text, last)) || (partly && "error" in out);
    const sends = sendsRow(text);
    const calls = callsName(text, d.name?.() ?? null);
    const heardVoice = voice.who(), notHim = heardVoice === "other" || heardVoice === "agent"; // the gate holds or drops it whatever the verdict
    // "Kirim" needs no verdict, but a question already let out is waited for: it may have become an order.
    const got = await quick.take(byPress || own || calls || sends || notHim || alreadyOut(text, since) ? null : text);
    const gone = alreadyOut(text, since); // asked again: Send may have been tapped meanwhile
    // He ended the talk before the verdict: neither sent nor lost. The row stays when it says it all.
    const row = rowText();
    if (stale(g)) return gone || (row !== null && addsNothing(text, row)) || keepsRow(voice, waited) ? undefined : holdBack(text, g);
    if (got.order === undefined && gone) { b.confirmCut(); return listen(); }
    if (sends && got.order === undefined) {
      b.confirmCut();
      const tone = cue("sent");
      sendHeld(d.managerId);
      await tone;
      return stale(g) ? undefined : listen();
    }
    // Words that belong to steps already running (`turn`), or were answered aloud (`said`), go with their note, whoever they sound like.
    const tied = got.turn !== undefined || got.said === true;
    const who = tied ? "unsure" : voice.who(); // read again: its print may have come meanwhile
    const ruled = gateOf({ pressed: byPress, voice: who === "maybe" ? "unsure" : who, judged: got.judged, named: calls, other: !tied && voices.nearby() });
    const verdict = own && !tied && ruled === "send" ? "hold" : ruled;
    if (got.order === undefined && verdict !== "send") {
      if (verdict === "hold" && !keepsRow(voice, waits)) holdBack(text, g, voice); // dropped: the manager's own voice came back, there is nothing to send
      return again();
    }
    clearRepeated(text);
    // A quick sentence already took the reply's place on the host: telling it to stop now would stop that sentence.
    if (!got.said) b.confirmCut();
    else if (r.held) b.stopReply();
    const tone = sentTone();
    if (got.order !== undefined) {
      voice.sent();
      quick.hold(got.order, Promise.resolve(forOrder(text, since)));
      await tone;
      return stale(g) ? undefined : listen();
    }
    const failed = await quick.send(marked(text), got.note, got.turn);
    if (failed === null) voice.sent();
    await tone;
    if (stale(g)) return;
    if (failed !== null) {
      // One failed send does not end the talk (the sender keeps the words): listen on with the reason; a second in a row ends it.
      if (++sendFails >= 2) return end(failed ? `${CONV_SAY.notSent} ${failed}` : CONV_SAY.notSent);
      notSent(failed);
      return listen();
    }
    sendFails = 0;
    answered();
    think(false); // listens on for more (no tone: the turn has not changed), or plays a reply that came meanwhile
  }

  /** His words went out: the reply heard before is done with, and only a new turn's end counts now. */
  const answered = (): void => { queue.settle(d.managerId); r.reply = newReply((state === "speaking" || r.held !== null) && r.reply.begun); };

  /** His words with the mark of a reply he talked over. */
  const withMark = (text: string): string => (r.interrupted ? `${text}\n\n${INTERRUPT_MARK}` : text);
  /** The same for words that go out now: the next ones carry no mark. */
  function marked(text: string): string {
    const message = withMark(text); r.interrupted = false; return message;
  }

  const notSent = (why: string): void => d.onNote(why ? `${SEND_FAILED} ${why}` : SEND_FAILED, null);

  /** The words of an order that was not carried out whole went out, or not; the mic may be open meanwhile, so it is left as it is. */
  function orderSent(failed: string | null): void {
    if (failed !== null) return notSent(failed);
    answered(); thinkAt = Date.now(); overAt = null; sawWorking = false; replyDue = true;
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

  /** Ends the turn being spoken, now. */
  function endTurn(): void {
    if (state === "hearing") void finishTurn();
  }

  /** A reply waits for the turn being spoken: this turn paused it, or it came meanwhile. */
  const replyWaits = (): boolean => b.r.held !== null || (queue.pending() && !hushed);

  /** A reply waits long already for the turn being spoken, `words` so far: only when they are his does it go on. */
  async function stillHis(words: string): Promise<void> {
    const since = spokeAt;
    do holdAt += BARGE.HOLD_MAX_MS; while (holdAt <= Date.now()); // a reply that came late in the turn asks once
    const his = outcomeOf({ text: words, clear: mic?.vad.clear() ?? null, said: [r.cutText ?? ""], brief: false }) === "turn"
      && (pressed || callsName(words, d.name?.() ?? null) || sendsRow(words) || (opened ? whose.heard() : (await quick.soFar(words)) === "pass"));
    if (!his && !pressed && since === spokeAt) endTurn(); // he may have pressed meanwhile
  }

  /** Another voice than his keeps the turn being spoken open after his last word, or keeps a reply waiting: then the turn ends. Every turn
   *  is looked at, for a TV may begin in this one. */
  function lookWhose(m: Mic): void {
    const v = whose;
    v.look(m, () => v === whose && state === "hearing" && !holding,
      () => !replyWaits() || pressed || callsName(liveNow(), d.name?.() ?? null), endTurn);
  }

  /** He sends the turn now instead of waiting out the pause: these words are his, and meant. */
  function sendNow(): void {
    if (state !== "hearing") return;
    tapped = true;
    tail = null;
    endTurn();
  }

  /** The key that says "this is for the manager" went down or up. Down: a reply stops, a paused conversation goes on, and the words he is
   *  saying, else his next ones, are his. Up after a `long` press: the turn ends now; after a short one it ends as usual. */
  function forMe(down: boolean, long = false): void {
    if (!live() || down === holding) return;
    if (!down) {
      if (long) endTurn(); // still held: all he said goes out
      holding = false;
      if (queue.pending() && !hushed && (state === "listening" || state === "adding")) startReply(); // it came while he held the key
      return;
    }
    holding = pressing = true;
    stopAllSpeech();
    pressing = false;
    if (paused.on) resumeByHand();
    r.ended = null; // words like the reply's last ones are said on purpose
    press = { until: mic ? Date.now() + PRESS_MS : null };
    if (state !== "hearing") return;
    pressed = tapped = true;
    tail = null;
    quick.beat({ heard: "", heardAt: null, quiet: 0, echo: null }); // he speaks on: an answer on its way must not end the turn
  }

  /** The Resume button. "manager lanjut" is only a voice, so it does not come through here. */
  function resumeByHand(): void {
    if (paused.on && live()) press = { until: null };
    paused.resume();
  }

  let offStop: (() => void) | null = null;
  let offWake: (() => void) | null = null;

  /** Space, Esc or a tap while a reply plays: every player in the tab stops (this reply too) and the owner's turn starts. False when
   *  nothing was playing. */
  function interrupt(): boolean {
    return stopAllSpeech();
  }

  /** Stops sending (the Pause button). Like "manager jeda", it is his own doing: a reply paused by a voice is cut for good. */
  function pause(): void {
    b.confirmCut();
    paused.pause();
  }

  /** The conversation's key: pauses, or goes on. The state alone does not tell a pause pressed while a reply speaks. */
  const togglePause = (): void => (paused.on ? resumeByHand() : pause());

  /** The owner paused the voice (T-1141): the reply stays where it is, with nobody listening, so silence is not taken for his turn. A turn
   *  he is speaking goes on; a reply it paused then waits here too. */
  function hush(): void {
    if (hushed || !live()) return;
    hushed = true;
    if (state !== "speaking") return; // another voice was paused: this conversation's next reply waits in the queue
    if (r.play) r.play.hold();
    else { parked = r.cur; r.cuts++; } // still loading: it does not start; or between two sentences
    r.playing = true; // nothing else plays and no turn starts
    if (r.wait) clearTimeout(r.wait);
    r.wait = null;
    b.shut();
  }

  /** Go on: the reply from the same place, with the mic read again for talking over it; or the reply that came meanwhile. */
  function unhush(): void {
    if (!hushed) return;
    hushed = false;
    const next = parked;
    parked = null;
    if (state !== "speaking") { if (queue.pending() && state !== "hearing") startReply(); return; }
    if (r.play) { r.play.go(); if (barge && !paused.on) void b.openBarge(); return; }
    r.playing = false;
    void b.playNext(next);
  }

  /** This conversation's part of "stop all speech", also of a paused reply and of one that waits for the end of a pause or of his turn (his
   *  message makes it stale, T-2345); forMe's press leaves that one waiting. */
  function cutReply(byHim: boolean): boolean {
    if (byHim && state === "speaking" && !paused.on) press = { until: null }; // he stopped it to speak himself
    const waited = state !== "speaking" && !r.held && queue.pending();
    if (waited && pressing) return false;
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
    const m = mic;
    if (m && now < deafTo) { m.probe.read(); m.vad.skip(now); return; } // read and forgotten, or the tone would count in the next reading
    if (state === "speaking") return b.bargeTick(now);
    if (m && state === "paused") return paused.tick(m, now);
    if (!m || (state !== "listening" && state !== "adding" && state !== "hearing")) return;
    // The pause that ends this turn, from the live words so far; measured before this frame, which only matters if loud (then no pause).
    const q = m.vad.quiet(now);
    // What paused the reply brings no live words, though they work: a ringtone or music, so the reply does not wait long for it.
    const words = liveNow();
    if (words !== shown) d.onLive?.(shown = words); // the thanks was his after all
    const wordless = b.r.held !== null && liveSeen && !words.trim() && (m.vad.clear() ?? 0) < CONV.CLEAR_MS;
    const endMs = holding ? Infinity : wordless ? BARGE.NO_WORDS_QUIET_MS : q === null ? CONV.END_SILENCE_MS : endSilenceOf(words, heardAt, now - q);
    const r = m.vad.feed(hear(m), now, endMs);
    preview?.hear(m.vad);
    // Nothing is asked about words that send the held row, that may be the manager's own voice, or whose beginning is missing: it may be a
    // "jangan". Those are judged once the turn is written down, from its recording.
    if (state === "hearing" && !holding && !paused.on && !opened && !sendsRow(words) && !alreadyOut(words, spokeAt) && !(tail && repeatsTail(words, tail))) quick.beat({ heard: words, heardAt, quiet: m.vad.quiet(now), echo: b.r.cutText });
    if (r === "speech" && state !== "hearing") { began(); quick.speech(); go("hearing"); d.onNote(null, null); preview?.speech(); }
    else if (r === "speech" && holding) countdown(null); // no pause sends it
    else if (r === "speech" && replyWaits() && (wordless ? now - pausedAt >= BARGE.NO_WORDS_MS : now >= holdAt)) void stillHis(words);
    else if (r === "speech") countdown(countdownOf(m.vad.quiet(now), endMs)); // a pause counts down; more speech cancels it
    else if (r === "end" || r === "max") void finishTurn();
    else if (r === "idle") {
      // While the manager works a quiet owner is waiting, not gone: only a quiet owner's own turn ends the conversation.
      if (!replyDue && now - quietSince >= CONV.IDLE_END_MS) return end(CONV_SAY.quiet);
      restart(m);
    }
    lookWhose(m);
  }

  /** Takes this manager's clips (an unnamed clip while it waits or speaks only from an older host that names none). */
  function onClip(ev: VoiceEvent): boolean {
    if (!live() || (!ev.end && !isClipId(ev.id))) return false;
    if (ev.managerId !== undefined) named = true;
    const waiting = state === "thinking" || state === "speaking" || state === "adding" || state === "paused"; // replies play while paused
    const mine = ev.managerId !== undefined ? ev.managerId === d.managerId : !named && waiting;
    if (!mine) return false;
    // A quick sentence answers the words he is saying: the reply they paused is over, and its clips must not stand before the answer.
    if (r.held && (ev as QueuedClip).quick) b.stopReply();
    if (!queue.push(ev, Date.now())) return true; // a stale turn's frame: dropped
    clipQueued(ev, "talk");
    if (ev.text) { r.said.set(ev.id, ev.text); if (r.said.size > SAID_MAX) r.said.delete(r.said.keys().next().value!); }
    if (ev.end && !r.playing && !r.held && queue.over(d.managerId)) r.reply = newReply(); // all of it was heard before its end came
    if (r.playing) { r.ahead ??= b.load(); return true; } // fetched while the current clip plays
    if (hushed) { speechChanged(); return true; } // the owner paused the voice: it waits for Go on
    if (holding) return true; // it waits until he lets go
    // Between clips (a held gap, or the pause before listening) the next step is decided again now; an end frame with nothing left
    // to play goes straight to the owner's turn.
    if (waiting || (state === "listening" && !ev.end)) startReply();
    return true; // hearing or sending: held until the owner's words are sent
  }

  /** Plays what is queued now (hearing, writing down or sending: once the owner's words are sent). His turn, or his adding to
   *  one, ends (nothing said yet). */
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
    r.play?.stop();
    r.play = null;
    r.playing = false;
    b.report();
    r.cur = null;
    r.held = null;
    b.shut();
    kept.drop();
    whileHeTalks("go on");
    r.saying = [];
    r.tail = "";
    r.ended = null;
    press = null;
    holding = false;
    r.cutText = null;
    r.reply = newReply();
    r.interrupted = false;
    replyDue = false;
    hushed = false;
    parked = null;
    paused.clear();
    queue.clear();
    quick.end();
    voices.end();
    whose = voices.begin(false); // with the row's voice, the last way to a print of the ended talk
    waits = null;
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
    press = { until: null };
    paused.clear();
    liveSeen = false;
    floor.lifted = floor.raw = null;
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
      barge = bargeRead = p.bargeIn;
      if (barge) void resumed.then(() => b.openOut(g)).catch(warn("the reply loopback could not open"));
      claimClips(onClip);
      offStop ??= addSpeechPlayer({ active: () => state === "speaking" || r.held !== null || (hushed && queue.pending()), stop: cutReply,
        pause: hush, resume: unhush, paused: () => hushed, who: () => d.managerId, hears: true });
      timer = setInterval(tick, CONV.TICK_MS);
      void listen("turn");
    })();
  }

  return { start, stop: end, sendNow, interrupt, pause, resume: resumeByHand, togglePause, forMe };
}
