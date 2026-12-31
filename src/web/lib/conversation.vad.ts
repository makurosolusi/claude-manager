// Pure part of the conversation mic (docs/plans/conversation-mic-t756.md): the states, the timings, the words on screen, and the voice-activity
// detector that decides when the owner's turn is over. Speech is the neural model's probability per frame (Silero VAD, vad.silero.ts,
// T-886) with hysteresis; where the model can't run, RMS against an adaptive noise floor decides instead.

import { PAUSE_SAY } from "@/lib/conversation.pause.ts";
import { words } from "../../lang/lang.ts";
import { loneThanks, onlyThanks } from "../../speech/speech.clean.ts";

/** "adding": the mic is open while the manager works on what was sent, so the owner can add more before its reply plays.
 *  "paused": the owner said "manager jeda"; only a short resume phrase is listened for (conversation.pause.ts).
 *  "transcribing": the turn's clip is being written down; "sending" follows once the words go to the manager (T-877). */
export type ConvState = "off" | "starting" | "listening" | "adding" | "hearing" | "transcribing" | "sending" | "thinking" | "speaking" | "paused";

export const CONV = {
  /** How often the detector reads the mic level. */
  TICK_MS: 50,
  /** Sound this long counts as speech (a cough or a click is shorter). */
  SPEECH_START_MS: 250,
  /** Silence this long after speech ends the owner's turn (long enough to pause and think). */
  END_SILENCE_MS: 3000,
  /** Silence this long ends the turn when the live words read as a finished sentence (conversation.endpoint.ts). */
  QUICK_SILENCE_MS: 1500,
  /** Live words that came this long before the speech ended are stale: the full pause applies. */
  LIVE_STALE_MS: 1500,
  /** A pause this long shows the countdown to sending (shorter gaps are breaths between words). */
  COUNTDOWN_AFTER_MS: 500,
  /** A turn with less speech than this is dropped, not sent. */
  MIN_SPEECH_MS: 400,
  /** No speech for this long: the recording starts over (keeps clips small). */
  IDLE_RESTART_MS: 15_000,
  /** No speech for this long: the conversation ends. */
  IDLE_END_MS: 120_000,
  /** One turn of the owner is cut here and sent. */
  TURN_MAX_MS: 120_000,
  /** A conversation ends after an hour. */
  SESSION_MAX_MS: 3_600_000,
  /** After the manager's turn ends with nothing spoken, the owner's turn starts after this. */
  REPLY_WAIT_MS: 30_000,
  /** The manager never started working within this: its turn counts as over. */
  REPLY_START_MS: 20_000,
  /** Pause after a reply played before his turn begins again (iOS switches audio routes late). */
  POST_PLAY_MS: 300,
  /** A reply that never reports its end counts as played this long after its length (a held AudioContext on iOS). */
  PLAY_GRACE_MS: 2000,
  /** Lowest level that counts as speech, and how far above the room's noise speech must be. */
  MIN_LEVEL: 0.015,
  /** The same for his turn's louder sound: at 0.015 the noise of a loud room, lifted, counted as a voice in 59 of 96 tries, at 0.03 in none. */
  LIFTED_MIN_LEVEL: 0.03,
  FLOOR_TIMES: 3,
  /** Weight of one quiet frame in the running noise floor. */
  FLOOR_WEIGHT: 0.05,
  /** Silence kept around the speech when a clip is trimmed before it is written down (T-882). */
  TRIM_PAD_MS: 250,
  /** Speech probability (neural VAD) that starts speech, and the lower one that keeps it going (hysteresis). */
  PROB_ON: 0.5,
  PROB_OFF: 0.35,
  /** A probability only a voice close by reaches: ringtones and notification tones stayed below it (T-584's trial, best 0.93). */
  CLEAR_PROB: 0.95,
  /** This much clear voice is somebody speaking to this microphone, however short the word ("Ya." has about 225). */
  CLEAR_MS: 100,
  /** A thanks with an answer, or one sent by hand, needs this much clear voice: a spoken one has about 575, a tone none. */
  THANKS_CLEAR_MS: 250,
  /** A quiet gap longer than this splits the speech into two segments (only segments are sent). */
  SEGMENT_GAP_MS: 300,
} as const;

/** One reading of the mic: its level, and the neural speech probability (0..1) since the last reading; `prob` null when the model is not
 *  running (still loading, or it failed: vad.silero.ts), then the level decides. A bare number is a level with no probability. */
export interface Hear { rms: number; prob: number | null }
export const hearOf = (h: number | Hear): Hear => (typeof h === "number" ? { rms: h, prob: null } : h);

/** The clear voice (ms) after reading `h`, which stands for the last `dt` ms; null once the model did not run: then nobody knows. */
export const addClear = (clear: number | null, h: Hear, dt: number): number | null =>
  clear === null || h.prob === null ? null : clear + (h.prob >= CONV.CLEAR_PROB ? Math.min(dt, 2 * CONV.TICK_MS) : 0);

/** A thanks nobody said. A lone one counts as not understood (coughs and laughs are written so, however clear) unless he sent it
 *  `byHand`; else it is one written for a tone, by its clear voice. */
export const phantomThanks = (text: string, clear: number | null, byHand = false): boolean =>
  (!byHand && loneThanks(text)) || (clear !== null && clear < CONV.THANKS_CLEAR_MS && onlyThanks(text));

/** A stretch of time in ms (absolute times, or offsets into a clip). */
export interface Span { from: number; to: number }

/** The sentences as the conversation keeps and compares them: English, whatever language the page is in. `convNote` draws one. */
export const CONV_SAY = {
  stopped: "Conversation ended.",
  words: "Conversation ended. Nothing was sent.",
  quiet: "Conversation ended after 2 minutes of quiet.",
  hidden: "Conversation ended because you left this tab.",
  session: "Conversation ended after an hour. Start it again to keep talking.",
  noKeys: "Voice can't run on this computer, so a conversation can't start. Text works as always.",
  noListenKey: "This computer can't hear your language yet, so a conversation can't start.",
  noSpeakKey: "This computer can't speak yet, so a conversation can't start.",
  noReply: "The reply was not read out. Your turn.",
  errors: "Conversation ended: what you said could not be written down twice in a row.",
  /** The server's SAY.slow (speech.listen.ts): every listening provider timed out. The talk goes on listening (T-877). */
  slow: "Couldn't hear you: speech service slow (timeout).",
  notSent: "Conversation ended: your message could not be sent.",
  unsupported: "This browser can't hold a spoken conversation here.",
} as const;
const SAY = words(
  CONV_SAY,
  {
    stopped: "Percakapan selesai.",
    words: "Percakapan selesai. Tidak ada yang dikirim.",
    quiet: "Percakapan selesai setelah 2 menit hening.",
    hidden: "Percakapan selesai karena Anda meninggalkan tab ini.",
    session: "Percakapan selesai setelah satu jam. Mulai lagi untuk terus berbicara.",
    noKeys: "Suara tidak bisa berjalan di komputer ini, jadi percakapan tidak bisa dimulai. Teks tetap bisa dipakai.",
    noListenKey: "Komputer ini belum bisa mendengar bahasa Anda, jadi percakapan tidak bisa dimulai.",
    noSpeakKey: "Komputer ini belum bisa bicara, jadi percakapan tidak bisa dimulai.",
    noReply: "Balasan tidak dibacakan. Giliran Anda.",
    errors: "Percakapan selesai: ucapan Anda dua kali berturut-turut tidak bisa dituliskan.",
    slow: "Suara Anda tidak tertangkap: layanan suara lambat (waktu habis).",
    notSent: "Percakapan selesai: pesan Anda tidak bisa dikirim.",
    unsupported: "Browser ini tidak bisa menjalankan percakapan suara di sini.",
  },
);

/** A conversation note in the page's language; any other text as it is. A notSent note may carry its reason after the sentence. */
export function convNote(text: string): string {
  const key = (Object.keys(CONV_SAY) as (keyof typeof CONV_SAY)[]).find((k) => text === CONV_SAY[k] || (k === "notSent" && text.startsWith(CONV_SAY[k])));
  return key ? SAY()[key] + text.slice(CONV_SAY[key].length) : text;
}

/** Root mean square of one frame of samples (-1..1). */
export function rmsOf(buf: Float32Array): number {
  if (buf.length === 0) return 0;
  let sum = 0;
  for (const v of buf) sum += v * v;
  return Math.sqrt(sum / buf.length);
}

/** The level that counts as speech for a noise floor (null: nothing heard yet), never under `least`. */
export const thresholdOf = (floor: number | null, least: number = CONV.MIN_LEVEL): number => Math.max(least, (floor ?? 0) * CONV.FLOOR_TIMES);

/** True when reading `h` is speech: the probability with hysteresis (`inSpeech`: the last reading was speech), else the level. */
export const isSpeech = (h: Hear, floor: number | null, inSpeech: boolean, least?: number): boolean =>
  h.prob !== null ? h.prob >= (inSpeech ? CONV.PROB_OFF : CONV.PROB_ON) : h.rms >= thresholdOf(floor, least);

export type VadResult = "quiet" | "speech" | "end" | "idle" | "max";
export interface Vad {
  /** One reading at time `t` (ms): "quiet" before speech, "speech" during it, "end" after `endMs` of closing silence
   *  (END_SILENCE_MS by default), "idle" when nothing was said for IDLE_RESTART_MS, "max" when the turn hits TURN_MAX_MS. */
  feed(h: number | Hear, t: number, endMs?: number): VadResult;
  /** The page's own sound may still be heard at `t`, so nothing is read. Speech right after it began meanwhile: its first piece reaches
   *  back to the start of the recording. */
  skip(t: number): void;
  /** Milliseconds of speech so far (first to last speech frame). */
  heard(): number;
  /** Milliseconds of clear voice since the speech began (addClear); null when the model did not run all that time. */
  clear(): number | null;
  /** Milliseconds since the last speech frame once speech started; null before it. */
  quiet(t: number): number | null;
  floor(): number | null;
  /** The stretches of speech so far (absolute times); empty before speech. */
  segments(): Span[];
}

/** A detector for one recording that started at `t0`; `floor` carries the room's noise over from the last one. `speechAt`: speech is
 *  already known to have started then (the owner talked over a reply, T-877), so a short pause after it ends the turn; `clearSoFar`: its
 *  clear voice up to now; `least`: the lowest level that counts as speech, MIN_LEVEL when not given. */
export function createVad(t0: number, floor: number | null = null, speechAt: number | null = null, clearSoFar: number | null = null, least?: number): Vad {
  let noise = floor;
  let run: number | null = null; // start of the current speech stretch, before speech is confirmed
  let started: number | null = speechAt;
  let lastLoud = speechAt ?? t0;
  let was = false; // the last reading was speech (the probability's hysteresis)
  let clear = clearSoFar;
  let last: number | null = null; // the previous reading
  let deafTo = -Infinity; // the last time nothing was read (skip)
  const segs: Span[] = speechAt === null ? [] : [{ from: speechAt, to: speechAt }];
  const extend = (from: number, t: number) => {
    const last = segs.at(-1);
    if (last && from - last.to <= CONV.SEGMENT_GAP_MS) last.to = t;
    else segs.push({ from, to: t });
  };
  return {
    feed(level, t, endMs = CONV.END_SILENCE_MS) {
      const h = hearOf(level);
      const loud = (was = isSpeech(h, noise, was, least));
      if (last === null && segs[0]) segs[0].to = t; // known speech goes on up to the first reading, or the clip would miss a part
      if (started === null && run === null) clear = 0; // counted from the start of a stretch
      clear = addClear(clear, h, last === null ? 0 : t - last);
      last = t;
      if (!loud) noise = noise === null ? h.rms : noise * (1 - CONV.FLOOR_WEIGHT) + h.rms * CONV.FLOOR_WEIGHT;
      if (started === null) {
        if (!loud) run = null;
        else {
          run ??= t;
          if (t - run >= CONV.SPEECH_START_MS || (clear ?? 0) >= CONV.CLEAR_MS) { started = run; lastLoud = t; extend(run - deafTo <= CONV.SEGMENT_GAP_MS ? t0 : run, t); return "speech"; }
        }
        return t - t0 >= CONV.IDLE_RESTART_MS ? "idle" : "quiet";
      }
      if (loud) { lastLoud = t; extend(t, t); }
      if (t - started >= CONV.TURN_MAX_MS) return "max";
      return t - lastLoud >= endMs ? "end" : "speech";
    },
    skip: (t) => { deafTo = t; },
    heard: () => (started === null ? 0 : lastLoud - started),
    clear: () => clear,
    quiet: (t) => (started === null ? null : t - lastLoud),
    floor: () => noise,
    segments: () => segs.map((s) => ({ ...s })),
  };
}

/** The parts of a `clipMs` clip recorded from `recAt` to send: each speech segment with `pad` ms around it, as offsets into the clip,
 *  overlapping ones merged; empty when nothing was said (then the clip is never sent). Speech at the edges stops at the clip's ends. */
export function speechWindows(segments: readonly Span[], recAt: number, clipMs: number, pad: number = CONV.TRIM_PAD_MS): Span[] {
  const out: Span[] = [];
  for (const s of [...segments].sort((a, b) => a.from - b.from)) {
    const from = Math.max(0, s.from - recAt - pad);
    const to = Math.min(clipMs, s.to - recAt + pad);
    if (to <= from) continue;
    const last = out.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}

/** 16-bit mono PCM WAV of `samples` (-1..1) at `rate` Hz: a trimmed clip every listening provider reads. */
export function wavOf(samples: Float32Array, rate: number): Blob {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true); // fmt chunk size
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true); // bytes per second
  out.setUint16(32, 2, true); // bytes per frame
  out.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff), true));
  return new Blob([out.buffer], { type: "audio/wav" });
}

/** Whole seconds left before a pause of `quietMs` sends the turn after `endMs`; null while there is no pause worth showing. */
export const countdownOf = (quietMs: number | null, endMs: number = CONV.END_SILENCE_MS): number | null =>
  quietMs === null || quietMs < CONV.COUNTDOWN_AFTER_MS ? null : Math.max(1, Math.ceil((endMs - quietMs) / 1000));

const END_WORDS = ["stop", "selesai", "berhenti", "udahan", "cukup", "pakai teks", "text only", "end conversation", "thats all"];
const END_RE = new RegExp(`^(?:${END_WORDS.join("|")})(?: (?:dulu|ya|percakapan))*$`);

/** True when the whole transcript is a word that ends the conversation ("stop", "selesai dulu", "That's all."); "stop the build" is not. */
export function endWords(text: string): boolean {
  const norm = text.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  return END_RE.test(norm);
}

const LABELS = words(
  {
    starting: "Starting…",
    listening: "Listening…",
    adding: "Still listening — add more",
    hearing: "Hearing you…",
    transcribing: "Writing down…",
    sending: "Sending…",
    thinking: "Waiting for the reply…",
    speaking: "Speaking…",
    paused: PAUSE_SAY.label,
  },
  {
    starting: "Memulai…",
    listening: "Mendengarkan…",
    adding: "Masih mendengarkan — silakan tambahkan",
    hearing: "Mendengar Anda…",
    transcribing: "Menuliskan…",
    sending: "Mengirim…",
    thinking: "Menunggu balasan…",
    speaking: "Berbicara…",
    paused: "Dijeda — ucapkan “manager lanjut”",
  },
);
/** The words shown for a state ("" when off), in the page's language. */
export const labelOf = (s: ConvState): string => (s === "off" ? "" : LABELS()[s]);
