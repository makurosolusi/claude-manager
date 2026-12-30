import { useEffect, useRef, useState } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { liveFromSettings } from "@/lib/live.options.ts";
import { finalWords, type Live } from "@/lib/live.transcript.ts";
import { createServerPreview, LIVE_FALLBACK, startLivePreview, type LivePreview } from "@/lib/live.fallback.ts";
import { dictationWords, firstWhole, liveWordsWanted, type LiveWords } from "@/lib/live.words.ts";
import { earlyTap, tapOf, warmTap } from "@/lib/live.words.tap.ts";
import { listenReady } from "@/lib/speech.client.ts";
import { CONV, createVad, rmsOf, speechWindows, wavOf, type Span, type Vad } from "@/lib/conversation.vad.ts";
import { speechProbe } from "@/lib/vad.probe.ts";
import { secureHint, type SecureEnv } from "@/lib/secure.context.ts";
import { words } from "../../lang/lang.ts";
import type { LiveMiss } from "../../speech/speech.usage.ts";

// The chat mic: record a clip in the browser, send it to POST /api/speech/transcribe, hand back the text. Audio stays in memory.

export const TRANSCRIBE_PATH = "/api/speech/transcribe";
export const WARM_PATH = "/api/speech/warm";
/** The owner is about to speak: this computer gets ready to listen meanwhile. Nothing waits for it; without it the first text only comes later. */
export const getReady = (): void => {
  sendJson("POST", WARM_PATH, {}, "*").catch((err: unknown) => console.warn("[mic] this computer was not asked to get ready", err));
};
/** While a recording runs without live words it is asked again this often, so the listening engine isn't put away before Stop. */
export const WARM_EVERY_MS = 45_000;
/** Recording stops by itself after this long (docs/plans/speech-providers-t736.md). */
export const MIC_MAX_MS = 300_000;
/** Clips shorter than this are dropped: a click on and off by mistake. */
export const MIC_MIN_MS = 700;
const TICK_MS = 250;
/** Recording formats in order of preference: webm/opus (Chrome, Firefox), then mp4 for Safari. */
export const MIC_FORMATS = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"] as const;

export const MIC_SAY = {
  blocked: "Microphone is blocked for this page. Allow it in the address bar, then try again.",
  none: "No microphone was found. Plug one in, then try again.",
  unsupported: "This browser can't record audio here.",
  short: "That was too short. Click the mic, talk, then click it again to stop.",
  quiet: "No speech was heard. Click the mic, talk, then click it again to stop.",
  failed: "The microphone could not start. Try again.",
  noKey: "This computer can't write down what you say; Settings › Voice says why.",
  network: "The recording did not reach the dashboard. Try again.",
  notOpen: "The microphone was not open yet. Press the key again.",
  heldShort: "That was too short. Hold the key while you talk.",
} as const;

const MIC_WORDS = words(
  MIC_SAY,
  {
    blocked: "Mikrofon diblokir untuk halaman ini. Izinkan di address bar, lalu coba lagi.",
    none: "Mikrofon tidak ditemukan. Colokkan satu, lalu coba lagi.",
    unsupported: "Browser ini tidak bisa merekam suara di sini.",
    short: "Terlalu pendek. Klik mikrofon, bicara, lalu klik lagi untuk berhenti.",
    quiet: "Tidak ada ucapan yang terdengar. Klik mikrofon, bicara, lalu klik lagi untuk berhenti.",
    failed: "Mikrofon tidak bisa dimulai. Coba lagi.",
    noKey: "Komputer ini tidak bisa menuliskan ucapan Anda; alasannya ada di Settings › Voice.",
    network: "Rekaman tidak sampai ke dashboard. Coba lagi.",
    notOpen: "Mikrofon belum siap. Tekan tombolnya lagi.",
    heldShort: "Terlalu pendek. Tahan tombolnya sambil bicara.",
  },
);

/** A mic sentence in the page's language (MIC_SAY is what is kept and compared); any other text as it is. */
export function micNote(text: string): string {
  const key = (Object.keys(MIC_SAY) as (keyof typeof MIC_SAY)[]).find((k) => MIC_SAY[k] === text);
  return key ? MIC_WORDS()[key] : text;
}

/** The first format the browser records, or "" to let it choose. */
export const pickMime = (supported: (type: string) => boolean): string => MIC_FORMATS.find((t) => supported(t)) ?? "";

/** The box after a transcript: added at the end, one space between, never replacing what was typed. */
export function appendTranscript(cur: string, text: string): string {
  const t = text.trim();
  if (!t) return cur;
  if (!cur.trim()) return t;
  return /\s$/.test(cur) ? `${cur}${t}` : `${cur} ${t}`;
}

/** What the box does with a change while live words are in it: the typed text without them, and whether they stay (the owner edited elsewhere: they become his text). */
export function typedOf(value: string, typed: string, live: string): { text: string; keepLive: boolean } {
  const tail = appendTranscript(typed, live).slice(typed.length);
  if (live.trim() && tail && value.endsWith(tail)) return { text: value.slice(0, value.length - tail.length), keepLive: true };
  return { text: value, keepLive: false };
}

/** Elapsed time as m:ss. */
export const fmtClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Plain words for a getUserMedia / MediaRecorder failure. On plain http an insecure address is the real cause, not a block. */
export function micError(err: unknown, w?: SecureEnv): string {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return secureHint("mic", w) ?? MIC_SAY.blocked;
  if (name === "NotFoundError" || name === "OverconstrainedError") return MIC_SAY.none;
  return MIC_SAY.failed;
}

/** Why the mic cannot start here: the secure-address hint on plain http, else the browser has no recorder. */
export const micUnavailable = (w?: SecureEnv): string => secureHint("mic", w) ?? MIC_SAY.unsupported;

/** True when no listening key is saved: the server's `code`, else (no code) the message pointing at Settings › Voice (or its old name, Speech providers). */
export const needsKey = (msg: string, code?: string | null): boolean => (code ? code === "no-key" : /Settings › (?:Voice|Speech providers)/.test(msg));
export const SPEECH_SETTINGS_HREF = "#/settings/voice";

/** Who heard it (`via`; a try answers `id`), how long that took, and for a try the model and cost, when the server says so. */
type Facts = { via?: string; ms?: number; model?: string; usd?: number | null };
/** A transcript, with what the server says about it. */
export type MicResult = ({ text: string; notice: string | null } & Facts) | { error: string; notice: string | null; code?: string };
/** A clip and its length. */
export interface Clip { blob: Blob; seconds: number }
/** What `onHeard` gets: the transcript, what is known about it, how long after Stop it came, and the clip itself (kept in memory,
 *  for a compare), cut to its speech only when asked for. */
export interface MicHeard extends Facts { text: string; waitedMs: number; clip: () => Promise<Clip> }

/** After Stop: why the live words were not used, how long after Stop this is, and what ends the upload when they came first after all. */
export interface AfterStop { why: LiveMiss; ms: number; signal: AbortSignal }

/** Uploads one clip (same headers as `uploadFile`: the session token and the audio type) to `url` and reads the answer. */
export async function sendAudio(clip: Blob, seconds: number, token: string, fetcher: typeof fetch = fetch, url: string = TRANSCRIBE_PATH, stop?: AfterStop): Promise<MicResult> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "POST",
      headers: {
        "X-CM-Token": token, "Content-Type": clip.type.split(";")[0] || "audio/webm", "x-audio-seconds": String(Math.round(seconds * 10) / 10),
        ...(stop ? { "x-live": stop.why, "x-live-ms": String(stop.ms) } : {}),
      },
      body: clip,
      signal: stop?.signal,
    });
  } catch {
    return { error: MIC_SAY.network, notice: null };
  }
  const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown; notice?: unknown; code?: unknown; via?: unknown; id?: unknown; ms?: unknown; model?: unknown; usd?: unknown } | null;
  const notice = typeof body?.notice === "string" ? body.notice : null;
  if (res.ok && typeof body?.text === "string") {
    const out: MicResult = { text: body.text, notice };
    const via = body.via ?? body.id;
    if (typeof via === "string") out.via = via;
    if (typeof body.ms === "number" && Number.isFinite(body.ms)) out.ms = body.ms;
    if (typeof body.model === "string") out.model = body.model;
    if (body.usd === null || (typeof body.usd === "number" && Number.isFinite(body.usd))) out.usd = body.usd;
    return out;
  }
  const error = typeof body?.error === "string" ? body.error : `Writing it down failed (${res.status}).`;
  return typeof body?.code === "string" ? { error, notice, code: body.code } : { error, notice };
}

/** Rate of a trimmed clip: what Whisper-type models listen at. */
const TRIM_RATE = 16_000;

/** The samples of `pcm` (at `rate` Hz) inside `wins` (ms offsets, speechWindows), joined in order. */
export function cutPcm(pcm: Float32Array, wins: readonly Span[], rate: number): Float32Array {
  const parts = wins.map((w) => pcm.subarray(Math.max(0, Math.floor((w.from / 1000) * rate)), Math.min(pcm.length, Math.ceil((w.to / 1000) * rate))));
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** `clip` cut to its speech windows (`wins`, speechWindows) as WAV, so no silence reaches the listening model (T-882, T-886); the clip
 *  unchanged when it can't be decoded here. Returns the audio and its length in seconds. */
export async function trimClip(clip: Blob, wins: readonly Span[], clipMs: number): Promise<Clip> {
  try {
    const ctx = new OfflineAudioContext(1, 1, TRIM_RATE);
    const audio = await ctx.decodeAudioData(await clip.arrayBuffer());
    const pcm = cutPcm(audio.getChannelData(0), wins, TRIM_RATE);
    if (!pcm.length) return { blob: clip, seconds: clipMs / 1000 };
    return { blob: wavOf(pcm, TRIM_RATE), seconds: pcm.length / TRIM_RATE };
  } catch (err) {
    console.warn("[mic] the clip could not be trimmed; sending it whole", err);
    return { blob: clip, seconds: clipMs / 1000 };
  }
}

/** The audio reader, made and started inside the click: made later, a browser may hold it suspended. Null: this browser has none. */
function openAudio(): AudioContext | null {
  try {
    const ctx = new AudioContext();
    if (ctx.state !== "running") ctx.resume().catch((err: unknown) => console.warn("[mic] the browser held the audio reader", err));
    warmTap(ctx);
    return ctx;
  } catch (err) {
    console.warn("[mic] no audio reader in this browser", err);
    return null;
  }
}
const closeAudio = (ctx: AudioContext | null): void => { ctx?.close().catch((err: unknown) => console.warn("[mic] the level reader did not close", err)); };

/** Readings further apart than this may have missed a word. */
const SPARSE_MS = 300;

/** Feeds `stream` (its level and the neural speech probability, vad.probe.ts) to a voice detector from `t0`. `speech(clipMs)` is the
 *  part to send (speechWindows; empty = no speech), or undefined when the mic was never read (no AudioContext, or one the browser held
 *  suspended) or only now and then (a hidden page's timers; a page in front that was merely busy doesn't count): then the clip goes
 *  whole. `onRead` gets the detector after each reading; `source` is the mic's node (null: not read). */
export function watchLevel(ctx: AudioContext | null, stream: MediaStream, t0: number, onRead: (vad: Vad) => void): { speech: (clipMs: number) => Span[] | undefined; close: () => void; source: AudioNode | null } {
  const unread = { speech: () => undefined, close: () => closeAudio(ctx), source: null };
  if (!ctx) return unread;
  const vad = createVad(t0);
  let read = false;
  let readAt = t0, sparse = false, wasHidden = false;
  const hidden = () => document.visibilityState === "hidden";
  try {
    wasHidden = hidden();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);
    const probe = speechProbe(ctx, source);
    const buf = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      if (ctx.state !== "running") return;
      analyser.getFloatTimeDomainData(buf);
      read = true;
      const at = Date.now();
      const isHidden = hidden();
      sparse ||= at - readAt > SPARSE_MS && (isHidden || wasHidden);
      readAt = at;
      wasHidden = isHidden;
      vad.feed({ rms: rmsOf(buf), prob: probe.read() }, at);
      onRead(vad);
    }, CONV.TICK_MS);
    const close = () => {
      clearInterval(timer);
      probe.close();
      closeAudio(ctx);
    };
    // The end counts too: a short clip may hold only one late reading.
    const endMissed = (clipMs: number) => t0 + clipMs - readAt > SPARSE_MS && (hidden() || wasHidden);
    return { speech: (clipMs) => (read && !sparse && !endMissed(clipMs) ? speechWindows(vad.segments(), t0, clipMs) : undefined), close, source };
  } catch (err) {
    console.warn("[mic] the mic level can't be read; the clip is sent whole", err);
    return unread;
  }
}

/** A live preview of the audio so far (live.fallback): the plain transcribe route with the session token, never a try route. */
export async function previewSend(clip: Blob, seconds: number, fetcher: typeof fetch = fetch): Promise<MicResult> {
  const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
  return sendAudio(clip, seconds, token, fetcher, TRANSCRIBE_PATH);
}

/** False (and every track stopped) when the composer left while the permission prompt was open: nothing may record unseen. */
export function keepStream(stream: MediaStream, gone: () => boolean): boolean {
  if (!gone()) return true;
  stream.getTracks().forEach((t) => t.stop());
  return false;
}

export type MicState = "idle" | "asking" | "recording" | "sending";

/** True once a recording started at `started` has run `maxMs` (capped at MIC_MAX_MS): it stops and is sent. */
export const stopDue = (started: number, now: number, maxMs: number = MIC_MAX_MS): boolean => now - started >= Math.min(maxMs, MIC_MAX_MS);

/** What the settings say about live words: the preview to make (null: none wanted), and whether this computer writes them as he speaks. */
interface LiveAsk { browser: Live | null; relayed: boolean }
async function askLive(here: boolean): Promise<LiveAsk> {
  try {
    const browser = await liveFromSettings();
    return { browser, relayed: browser !== null && (await liveWordsWanted(here ? "local" : undefined)) };
  } catch (err) {
    console.warn("[mic] whether live words are on could not be read; the text comes after Stop", err);
    return { browser: null, relayed: false };
  }
}

/** A toggle recorder: `toggle()` starts (asking for the mic the first time) and stops-and-sends; `discard()` drops the clip (Esc).
 * For a key that is held: `begin()` starts and says whether it was free to, `finish()` stops and sends, or gives up a mic that is not open yet.
 * `maxMs` stops and sends by itself sooner (Settings › Voice › Try it); `onHeard` also gets who heard it, how fast and the clip;
 * `url` sends the clip elsewhere (a try: POST /api/speech/try/listen); with `here` its words come as in the chat while he speaks, or not at all. */
export function useMic({ onText, maxMs = MIC_MAX_MS, onHeard, url, onLive, here = false }: { onText: (text: string) => void; maxMs?: number; onHeard?: (h: MicHeard) => void; url?: string; onLive?: (text: string) => void; here?: boolean }) {
  const [state, show] = useState<MicState>("idle");
  const now = useRef<MicState>("idle"); // `state` without waiting for the next draw: a second quick press must see the first
  const setState = (s: MicState) => { now.current = s; show(s); };
  const drop = useRef<(say?: string) => void>(() => {}); // ends a press whose microphone is still opening
  const [elapsed, setElapsed] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; started: number; stopped: number | null; keep: boolean; held: boolean; timers: ReturnType<typeof setInterval>[]; level: ReturnType<typeof watchLevel> } | null>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const liveCb = useRef(onLive);
  liveCb.current = onLive;
  const heard = useRef(onHeard);
  heard.current = onHeard;
  const to = useRef(url ?? TRANSCRIBE_PATH);
  to.current = url ?? TRANSCRIBE_PATH;

  const release = () => {
    const cur = rec.current;
    if (!cur) return;
    cur.timers.forEach(clearInterval);
    cur.level.close();
    cur.stream.getTracks().forEach((t) => t.stop());
  };
  useEffect(() => () => { drop.current(); if (rec.current) { rec.current.keep = false; if (rec.current.r.state !== "inactive") rec.current.r.stop(); release(); } }, []);

  const stop = (keep: boolean, held = false) => {
    const cur = rec.current;
    if (!cur || cur.r.state === "inactive") return;
    cur.keep = keep;
    cur.held = held;
    cur.stopped = Date.now();
    cur.r.stop();
  };

  // The microphone opens in the click itself, so no word is lost to a question on its way to the dashboard; the questions go beside it.
  const start = () => {
    setMessage(null);
    setCode(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) { setMessage(micUnavailable()); return; }
    setState("asking");
    const ctx = openAudio();
    const asked = navigator.mediaDevices.getUserMedia({ audio: true });
    let stream: MediaStream | null = null;
    let over = false; // stopped or dropped
    /** Ends this press before its Stop: microphone off, nothing sent; `say` is what the owner reads. */
    const end = (say: string | null = null, why: string | null = null) => {
      if (over) return;
      over = true;
      if (rec.current) stop(false);
      else {
        stream?.getTracks().forEach((t) => t.stop());
        closeAudio(ctx);
        setState("idle");
      }
      setMessage(say);
      setCode(why);
    };
    drop.current = end;
    const mine = !url || here; // the text is written on this computer
    if (mine) getReady();
    void listenReady().then((ok) => { if (!ok) end(MIC_SAY.noKey, "no-key"); });
    asked.then((s) => {
      if (!keepStream(s, () => over)) return;
      stream = s;
      record(s, ctx, mine && liveCb.current ? wanted : null, () => { over = true; });
    }).catch((err: unknown) => {
      console.warn("[mic] the microphone did not start", err);
      end(micError(err));
    });
    const wanted = mine && liveCb.current ? askLive(here) : null;
  };

  /** Records `stream` until Stop. `wanted`: what the settings say about live words, which join when it is known; null: none. */
  const record = (stream: MediaStream, ctx: AudioContext | null, wanted: Promise<LiveAsk> | null, onStop: () => void) => {
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    const started = Date.now();
    const cur = { r, stream, started, stopped: null as number | null, keep: true, held: false, timers: [] as ReturnType<typeof setInterval>[], level: watchLevel(ctx, stream, started, (vad) => live?.hear(vad)) };
    const early = wanted && cur.level.source ? earlyTap(tapOf(cur.level.source)) : null; // kept until the settings are known
    let words: LiveWords | null = null;
    let live: LivePreview | null = null;
    let miss: LiveMiss = wanted ? "not-ready" : "none"; // while there are no live words
    // Live words: as he speaks, else (failing or hearing nothing) the audio so far through the transcribe route. Both on this computer.
    // A try has nobody to fall back on: when this computer can't write them, the text comes after Stop, and that is no news.
    const join = ({ browser, relayed }: LiveAsk) => {
      if (r.state === "inactive") return;
      if (relayed && early) words = dictationWords(early.tap);
      else { early?.drop(); miss = "none"; }
      if (!words) cur.timers.push(setInterval(getReady, WARM_EVERY_MS));
      if (!browser || (here && !words)) return;
      live = startLivePreview({
        live: words,
        browser: here ? null : browser,
        server: here ? null : (cb) => createServerPreview({ ...cb, type: r.mimeType || mime || "audio/webm", send: (clip) => previewSend(clip, (Date.now() - started) / 1000) }),
        onText: (t) => liveCb.current?.(t),
        onReason: (line) => { if (!here) setMessage(line); },
      });
      for (const c of chunks) live.add(c);
    };
    r.ondataavailable = (e) => { if (e.data.size > 0) { chunks.push(e.data); live?.add(e.data); } };
    r.onstop = () => {
      onStop();
      if (!words) early?.drop();
      release();
      rec.current = null;
      const ms = Date.now() - started;
      const shown = live?.stop() ?? "";
      const speech = cur.level.speech(ms);
      const quiet = speech?.length === 0; // the mic was read and no speech was in it: never sent (T-886)
      if (!cur.keep || ms < MIC_MIN_MS || quiet) { words?.cancel(); liveCb.current?.(""); }
      if (!cur.keep) { setState("idle"); return; }
      if (ms < MIC_MIN_MS) { setState("idle"); setMessage(cur.held ? MIC_SAY.heldShort : MIC_SAY.short); return; }
      if (quiet) { setState("idle"); setMessage(MIC_SAY.quiet); return; }
      setState("sending");
      void (async () => {
        const whole = new Blob(chunks, { type: r.mimeType || mime });
        let cut: Promise<Clip> | null = null;
        const clip = () => (cut ??= speech ? trimClip(whole, speech, ms) : Promise.resolve({ blob: whole, seconds: ms / 1000 }));
        const since = () => Date.now() - (cur.stopped ?? started + ms);
        const usable = words && (!here || words.by === "local") ? words : null;
        const won = await firstWhole<MicResult>({
          words: usable,
          miss: usable ? (speech ? usable.miss() : "held") : miss, // no reading of the mic: the browser held its audio
          whole: (a) => "text" in a && a.text.trim() !== "",
          upload: async (why, signal) => {
            const after = since();
            const { blob, seconds } = await clip();
            return sendAudio(blob, seconds, (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "", fetch, to.current, { why, ms: after, signal });
          },
        });
        const out: MicResult = "clip" in won ? won.clip : { text: won.text, notice: null, via: usable?.by };
        const waitedMs = since();
        setState("idle");
        liveCb.current?.(""); // the server's text (or, failing that, the live words) takes the live words' place
        const final = finalWords(out, shown);
        if ("text" in out) { cb.current(final ?? out.text); heard.current?.({ text: out.text, via: out.via, ms: out.ms, model: out.model, usd: out.usd, waitedMs, clip }); }
        else if (final) cb.current(final);
        setMessage("error" in out ? out.error : out.notice);
        setCode("error" in out ? out.code ?? null : null);
      })();
    };
    r.start(wanted ? LIVE_FALLBACK.sliceMs : undefined); // timeslices: a preview can send what was recorded so far
    rec.current = cur;
    void (wanted ?? Promise.resolve<LiveAsk>({ browser: null, relayed: false })).then(join);
    setElapsed(0);
    setState("recording");
    cur.timers.push(setInterval(() => setElapsed(Date.now() - started), TICK_MS));
    cur.timers.push(setInterval(() => { if (stopDue(started, Date.now(), maxMs)) stop(true); }, TICK_MS));
  };

  const toggle = () => {
    if (now.current === "recording") stop(true);
    else if (now.current === "asking") drop.current(); // pressed twice: he does not want it
    else if (now.current === "idle") start();
  };
  const begin = (): boolean => {
    if (now.current !== "idle") return false;
    start();
    return true;
  };
  const finish = () => {
    if (now.current === "recording") stop(true, true);
    else if (now.current === "asking") drop.current(MIC_SAY.notOpen);
  };
  const running = (): boolean => now.current === "asking" || now.current === "recording";
  return { state, elapsed, message, code, toggle, begin, finish, running, discard: () => (now.current === "asking" ? drop.current() : stop(false)), dismiss: () => setMessage(null) };
}
