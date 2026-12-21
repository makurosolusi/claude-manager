import { getSession, loadSession } from "@/lib/api.write.ts";
import { OPENROUTER_HREF, speechReady, type SpeechReady } from "@/lib/speech.client.ts";
import { keepStream, MIC_SAY, micError, pickMime, previewSend, sendAudio, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { claimClips, fetchClip, isClipId, noteInput, type VoiceEvent } from "@/lib/voice.browser.ts";
import { getReplies, putReplies } from "@/lib/voice.replies.ts";
import { CONV, CONV_SAY, createVad, endWords, rmsOf, type ConvState, type Vad } from "@/lib/conversation.vad.ts";
import { setConversationOn } from "@/lib/conversation.lock.ts";
import { playClip } from "@/lib/conversation.play.ts";
import { ClipQueue } from "@/lib/voice.queue.ts";
import { liveFromSettings } from "@/lib/live.options.ts";
import { finalWords } from "@/lib/live.transcript.ts";
import { LIVE_FALLBACK, type LivePreview } from "@/lib/live.fallback.ts";
import { startConvLive } from "@/lib/conversation.live.ts";
import { playCue, playSentCue } from "@/lib/conversation.cue.ts";

// The conversation mic (docs/plans/conversation-mic-t756.md): listen until the owner stops talking, write it down and send it, wait for the
// manager, play its spoken reply in this tab, listen again, until the owner turns it off. The mic is closed while the reply plays (iOS sends
// playback to the earpiece while a mic is live) and opened again for each listening turn. Replies play through one AudioContext made in the
// start click, which is what unlocks sound in Safari.

export interface ConvDeps {
  managerId: string;
  /** Sends the owner's words as a dictated message; false when it was not accepted. */
  send: (text: string) => void | Promise<boolean>;
  /** The manager's turn is running. */
  working: () => boolean;
  onState: (s: ConvState) => void;
  onNote: (note: string | null, href: string | null) => void;
  /** The words heard so far this turn, live ("" = none or turn over); absent = no live preview. */
  onLive?: (text: string) => void;
}

type AudioSessionNav = Navigator & { audioSession?: { type: string } };
/** Safari's audio session (not in every browser; not verified on iOS). */
const setAudioSession = (type: string) => { const a = (navigator as AudioSessionNav).audioSession; if (a) a.type = type; };
const warn = (what: string) => (err: unknown) => console.warn(`conversation: ${what}: ${(err as Error)?.message ?? String(err)}`);

interface Mic { stream: MediaStream; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; buf: Float32Array<ArrayBuffer>; rec: MediaRecorder; chunks: Blob[]; vad: Vad; recAt: number }
interface Clip { blob: Blob; ms: number; heard: number }

/** What a conversation still lacks, in plain words with the Settings › Voice row that fixes it; null when it can start. */
export function missingKeys(r: SpeechReady): { text: string; href: string } | null {
  if (!r.listen && !r.speak) return { text: CONV_SAY.noKeys, href: OPENROUTER_HREF };
  if (!r.listen) return { text: CONV_SAY.noListenKey, href: SPEECH_SETTINGS_HREF };
  if (!r.speak) return { text: CONV_SAY.noSpeakKey, href: OPENROUTER_HREF };
  return null;
}

/** Manager voice › Speech server (address, model, language). */
const VOICE_SERVER_HREF = "#/settings/voice?focus=voice-server";
/** The host's reason spoken replies can't start, as a sentence. */
export const hostWhy = (why: string | null): string =>
  why ? `Spoken replies can't start: ${why.charAt(0).toLowerCase()}${why.slice(1).replace(/\.$/, "")}.` : CONV_SAY.noSpeakKey;

/** One conversation for one manager. `start()` must run inside the click; `stop(note)` ends it from any state. */
export function createConversation(d: ConvDeps) {
  let state: ConvState = "off";
  let gen = 0; // one per start: a late answer from an ended session is ignored
  let turn = 0; // one per mic open or close: a late mic grant for an old turn is dropped
  let ctx: AudioContext | null = null;
  let mic: Mic | null = null;
  let preview: LivePreview | null = null; // the live preview of this listening turn (browser, else the server once speech starts)
  let liveWords = ""; // its words when the mic closed
  let timer: ReturnType<typeof setInterval> | null = null;
  let wait: ReturnType<typeof setTimeout> | null = null;
  let stopPlay: (() => void) | null = null;
  let playing = false;
  let named = false; // a clip naming its manager was seen: this host names them all, so an unnamed clip (a notice) is not a reply
  const queue = new ClipQueue(); // this manager's reply clips in turn order (voice.queue.ts)
  let ahead: Promise<AudioBuffer | null> | null = null; // the next clip, fetched and decoded while one plays
  let startedAt = 0, quietSince = 0, thinkAt = 0, errors = 0;
  let overAt: number | null = null, sawWorking = false, wasOn: boolean | null = null, floor: number | null = null;

  const go = (s: ConvState) => { state = s; d.onState(s); };
  const live = () => state !== "off";
  /** After an await: this session (`g`) was stopped, or stopped and started again. */
  const stale = (g: number) => g !== gen || !live() || !ctx;

  function record(m: Pick<Mic, "stream"> & Partial<Mic>): Mic {
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(m.stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size > 0) { chunks.push(e.data); preview?.add(e.data); } };
    rec.start(d.onLive ? LIVE_FALLBACK.sliceMs : undefined); // timeslices: a server preview can send what was recorded so far
    const recAt = Date.now();
    return Object.assign(m, { rec, chunks, recAt, vad: createVad(recAt, m.vad?.floor() ?? floor) }) as Mic;
  }

  /** Releases the mic; with `keep`, resolves to what was recorded. */
  function closeMic(keep: boolean): Promise<Clip | null> {
    turn++;
    liveWords = preview?.stop() ?? "";
    preview = null;
    if (!keep) d.onLive?.("");
    const m = mic;
    mic = null;
    if (!m) return Promise.resolve(null);
    floor = m.vad.floor();
    m.source.disconnect();
    const r = m.rec;
    const done = new Promise<Clip | null>((resolve) => {
      if (!keep || r.state === "inactive") return resolve(null);
      r.onstop = () => resolve({ blob: new Blob(m.chunks, { type: r.mimeType }), ms: Date.now() - m.recAt, heard: m.vad.heard() });
    });
    if (r.state !== "inactive") r.stop();
    m.stream.getTracks().forEach((t) => t.stop());
    return done;
  }

  /** Opens the mic for the owner's turn; `cue` (the turn really changed: start, or the reply is over) plays the tone first, not a retry. */
  async function listen(cue = false): Promise<void> {
    if (!live() || !ctx) return;
    if (queue.pending()) return playNext();
    go("listening");
    quietSince = Date.now();
    const my = ++turn;
    if (cue) {
      await playCue(ctx); // "your turn", ended before the mic opens so it is neither recorded nor heard as speech
      if (my !== turn || state !== "listening" || !ctx) return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      if (my === turn) end(micError(err));
      return;
    }
    if (!keepStream(stream, () => my !== turn || state !== "listening" || !ctx) || !ctx) return;
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    mic = record({ stream, source: src, analyser, buf: new Float32Array(analyser.fftSize) });
    // The mic was unplugged or the system took it (iOS): end now instead of waiting out the quiet limit.
    stream.getAudioTracks().forEach((t) => { t.onended = () => { if (my === turn) end(MIC_SAY.failed); }; });
    const l = d.onLive ? await liveFromSettings() : null;
    const m = mic;
    if (!l || my !== turn || !m) return; // the mic may have closed meanwhile: then nothing starts
    preview = startConvLive({ browser: l, chunks: m.chunks, type: m.rec.mimeType || "audio/webm", recAt: () => m.recAt, send: previewSend,
      onText: (t) => d.onLive?.(t), onReason: (line) => d.onNote(line, null) });
    if ((state as ConvState) === "hearing") preview.speech(); // speech began while the settings were read
  }

  async function finishTurn(): Promise<void> {
    const g = gen;
    go("sending");
    const clip = await closeMic(true);
    const words = liveWords; // what the browser heard while the clip was recorded (a preview; the server's text wins)
    if (stale(g)) return;
    if (!clip || clip.heard < CONV.MIN_SPEECH_MS) { d.onLive?.(""); return listen(); }
    if (ctx) playSentCue(ctx); // a real turn: the mic is closed, so the tone is not recorded
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    if (stale(g)) return;
    const out = await sendAudio(clip.blob, clip.ms / 1000, token);
    if (stale(g)) return;
    if ("error" in out) {
      if (out.code === "no-key") return end(MIC_SAY.noKey, SPEECH_SETTINGS_HREF);
      if (out.code === "silence") { d.onLive?.(""); return listen(); }
      if (!words.trim()) {
        if (++errors >= 2) return end(CONV_SAY.errors);
        d.onNote(out.error, null);
        return listen();
      }
    } else errors = 0;
    const text = finalWords(out, words) ?? "";
    if (!text) { d.onLive?.(""); return listen(); }
    d.onLive?.("");
    if (endWords(text)) return end(CONV_SAY.words);
    const ok = await Promise.resolve(d.send(text)).catch((err: unknown) => { warn(`sending to ${d.managerId} failed`)(err); return false; });
    if (stale(g)) return;
    if (ok === false) return end(CONV_SAY.notSent);
    queue.settle(d.managerId); // the reply heard before is done with: only a new turn's end counts now
    think(false);
    if (queue.pending()) void playNext();
  }

  function think(working: boolean): void {
    go("thinking");
    thinkAt = Date.now();
    overAt = null;
    sawWorking = working;
  }

  /** Fetches and decodes the next ready clip; null when none is ready. */
  function load(): Promise<AudioBuffer | null> | null {
    const id = queue.next(Date.now());
    const c = ctx;
    if (id === null || !c) return null;
    return (async () => {
      const blob = await fetchClip(id).catch((err: unknown) => { warn(`clip ${id} could not be fetched`)(err); return null; });
      const bytes = blob ? await blob.arrayBuffer() : null;
      if (!bytes || ctx !== c) return null;
      return c.decodeAudioData(bytes).catch((err: unknown) => { warn(`clip ${id} could not be decoded`)(err); return null; });
    })();
  }

  /** Runs `fn` after `ms` in place of whatever was waiting (one pending step at a time). */
  function later(fn: () => void, ms: number): void {
    if (wait) clearTimeout(wait);
    wait = setTimeout(() => { wait = null; fn(); }, ms);
  }

  async function playNext(): Promise<void> {
    if (playing || !live() || !ctx) return;
    const next = ahead ?? load();
    ahead = null;
    if (!next) return idle();
    const g = gen;
    playing = true;
    go("speaking");
    const audio = await next;
    if (stale(g) || !ctx) return;
    if (!audio) { playing = false; return playNext(); } // skipped: gone or unreadable
    ahead ??= load();
    stopPlay = playClip(ctx, audio, () => { stopPlay = null; playing = false; void playNext(); });
  }

  /** Nothing ready to play: a missing chunk is waited for a moment, else the reply is over for now. */
  function idle(): void {
    const ms = queue.retryIn(Date.now());
    if (ms !== null) return later(() => void playNext(), ms);
    afterPlay();
  }

  function afterPlay(): void {
    // The reply's end frame came and its last clip played: the owner's turn starts now, even while the manager still works.
    if (!queue.over(d.managerId) && d.working()) return think(true);
    later(() => void listen(true), CONV.POST_PLAY_MS);
  }

  function tick(): void {
    const now = Date.now();
    if (now - startedAt >= CONV.SESSION_MAX_MS) return end(CONV_SAY.session);
    if (state === "thinking") {
      if (d.working()) { sawWorking = true; overAt = null; return; }
      if (!sawWorking && now - thinkAt < CONV.REPLY_START_MS) return;
      overAt ??= now;
      if (now - overAt >= CONV.REPLY_WAIT_MS) { d.onNote(CONV_SAY.noReply, null); void listen(true); }
      return;
    }
    const m = mic;
    if (!m || (state !== "listening" && state !== "hearing")) return;
    m.analyser.getFloatTimeDomainData(m.buf);
    const r = m.vad.feed(rmsOf(m.buf), now);
    if (r === "speech" && state === "listening") { go("hearing"); d.onNote(null, null); preview?.speech(); }
    else if (r === "end" || r === "max") void finishTurn();
    else if (r === "idle") {
      if (now - quietSince >= CONV.IDLE_END_MS) return end(CONV_SAY.quiet);
      m.rec.ondataavailable = null; // a fresh recording keeps the clip small
      m.rec.stop();
      preview?.reset(); // a new file: its first chunk carries the header
      record(m);
    }
  }

  /** Takes this manager's clips (an unnamed clip while it waits or speaks only from an older host that names none). */
  function onClip(ev: VoiceEvent): boolean {
    if (!live() || (!ev.end && !isClipId(ev.id))) return false;
    if (ev.managerId !== undefined) named = true;
    const mine = ev.managerId !== undefined ? ev.managerId === d.managerId : !named && (state === "thinking" || state === "speaking");
    if (!mine) return false;
    if (!queue.push(ev, Date.now())) return true; // a stale turn's frame: dropped
    if (playing) { ahead ??= load(); return true; } // fetched while the current clip plays
    if (state === "thinking" || state === "speaking") {
      // Between clips (a held gap, or the pause before listening) the next step is decided again now; an end frame with nothing left
      // to play goes straight to the owner's turn.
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
    stopPlay?.();
    stopPlay = null;
    playing = false;
    queue.clear();
    ahead = null;
    ctx?.close().catch(warn("the audio could not be closed"));
    ctx = null;
    claimClips(null);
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
    ctx.resume().catch(warn("the audio could not start"));
    const g = ++gen;
    startedAt = Date.now();
    errors = 0;
    floor = null;
    d.onNote(null, null);
    go("starting");
    setConversationOn(true);
    setAudioSession("play-and-record");
    void (async () => {
      const [ready, replies] = await Promise.all([speechReady(), getReplies().catch((err: unknown) => { warn("voice replies could not be read")(err); return null; })]);
      if (g !== gen || state !== "starting") return;
      const missing = missingKeys(ready);
      if (missing) return end(missing.text, missing.href);
      // A key is saved but the host still can't speak (e.g. an unusable speech server address): its own reason.
      if (replies && !replies.ready) return end(hostWhy(replies.why), VOICE_SERVER_HREF);
      wasOn = replies?.web[d.managerId]?.on === true; // unknown counts as off, so the end turns replies back off
      claimClips(onClip);
      timer = setInterval(tick, CONV.TICK_MS);
      void listen(true);
    })();
  }

  return { start, stop: end };
}
