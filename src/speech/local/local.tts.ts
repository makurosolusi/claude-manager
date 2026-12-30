// Speaks with Supertonic 3 through sherpa-onnx's addon: one sentence after another, the voice loaded at the first one.
import { join } from "node:path";
import { createRepair, type Repair } from "./local.files.ts";
import { EngineError, untilAborted, type Speaker } from "./local.types.ts";
import { wavOf } from "./local.wav.ts";

/** A voice's place here is its number (`sid`) in the model. */
export const VOICES = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"] as const;
export const SPEAK_LANGUAGES: readonly string[] = "en ko ja ar bg cs da de el es et fi fr hi hr hu id it lt lv nl pl pt ro ru sk sl sv tr uk vi".split(" ");

const MAX_CHARS = 5_000;
const SPEED = 1.05;
const MIN_SPEED = 0.7;
const MAX_SPEED = 1.5;
const STEPS = 5;
/** Sentences are joined up to this much; a hang-up is noticed between two such pieces. */
const PIECE_CHARS = 160;
/** Longer than the engine lives without use (3 minutes), so the voice stays as long as the engine does. */
const FREE_AFTER_MS = 5 * 60_000;
const SAYABLE = /[\p{L}\p{N}]/u;

// The model leaves about half a second of nothing before and after the words of each piece; it is cut to this.
const WINDOW_SECONDS = 0.01;
/** A window is loud from this share of the loudest one's RMS. */
const LOUD_SHARE = 0.03;
const LEAD_SECONDS = 0.06;
const TAIL_SENTENCE_SECONDS = 0.26;
const TAIL_SECONDS = 0.09;
const FADE_SECONDS = 0.005;
const SENTENCE_END = /[.!?…:]["'”’»)\]}]*$/;

export interface Voice {
  /** `keepGoing` is asked after each part; false stops the rest. */
  say(text: string, o: { sid: number; speed: number; lang: string }, keepGoing: () => boolean): Promise<{ samples: Float32Array; rate: number }>;
  close(): void;
}

export interface TtsDeps {
  files(signal: AbortSignal): Promise<Record<string, string>>;
  load(files: Record<string, string>): Promise<Voice>;
  /** After a failed load: the files fetched again when one was wrong (local.files.ts), else null. */
  repair: Repair;
  /** The voice leaves the memory after this long without a sentence. */
  freeAfterMs: number;
}

// A native library is loaded once in a process, so what it gave is kept for the next voice.
const addons = new Map<string, any>();

export function addonAt(path: string): any {
  let addon = addons.get(path);
  if (!addon) {
    const mod: { exports: any } = { exports: {} };
    process.dlopen(mod, path);
    addons.set(path, (addon = mod.exports));
  }
  return addon;
}

export async function loadVoice(files: Record<string, string>): Promise<Voice> {
  const addon = addonAt(join(files["sherpa-onnx.tgz"]!, "sherpa-onnx.node"));
  let handle: unknown = addon.createOfflineTts({
    model: {
      supertonic: {
        durationPredictor: files["duration_predictor.int8.onnx"],
        textEncoder: files["text_encoder.int8.onnx"],
        vectorEstimator: files["vector_estimator.int8.onnx"],
        vocoder: files["vocoder.int8.onnx"],
        ttsJson: files["tts.json"],
        unicodeIndexer: files["unicode_indexer.bin"],
        voiceStyle: files["voice.bin"],
      },
      numThreads: navigator.hardwareConcurrency > 1 ? 2 : 1,
      debug: false,
      provider: "cpu",
    },
    maxNumSentences: 1,
  });
  return {
    async say(text, { sid, speed, lang }, keepGoing) {
      const made = await addon.offlineTtsGenerateAsyncWithConfig(handle, {
        text,
        enableExternalBuffer: false,
        generationConfig: { sid, speed, numSteps: STEPS, extra: { lang } },
        callback: () => (keepGoing() ? 1 : 0),
      });
      return { samples: made.samples, rate: made.sampleRate };
    },
    close() {
      handle = undefined; // the addon frees the model when its handle is collected
      setTimeout(() => Bun.gc(true), 0).unref();
    },
  };
}

interface Sentence {
  text: string;
  sid: number;
  speed: number;
  lang: string;
}

/** What the request asks for, checked. No sentence of ours repeats its text. */
async function sentenceOf(req: Request): Promise<Sentence> {
  let body: Record<string, unknown>;
  try {
    body = Object(await req.json());
  } catch {
    req.signal.throwIfAborted();
    throw new EngineError(400, "Send what to say as JSON."); // the parser's message could quote the text
  }
  const { input, voice, speed } = body;
  if (typeof input !== "string" || !SAYABLE.test(input)) throw new EngineError(400, "There is nothing to say.");
  if (input.length > MAX_CHARS) throw new EngineError(413, `This computer says ${MAX_CHARS.toLocaleString("en-US")} characters at once at most.`);
  const asked = body.lang || body.language;
  const lang = (typeof asked === "string" && asked.trim().toLowerCase().split(/[-_]/)[0]) || "id";
  const code = lang === "ms" ? "id" : lang; // the model has no Malay; Indonesian reads it well
  if (!SPEAK_LANGUAGES.includes(code)) throw new EngineError(400, `This computer can't speak that language. It speaks: ${SPEAK_LANGUAGES.join(", ")}.`);
  const name = typeof voice === "string" ? voice.trim().toUpperCase() : "";
  return {
    text: input.trim(),
    sid: Math.max(0, VOICES.indexOf(name as (typeof VOICES)[number])),
    speed: typeof speed === "number" ? Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed)) : SPEED,
    lang: code,
  };
}

/** The text cut at sentence ends. Marks alone are never a piece: they stay with a neighbour. */
function piecesOf(text: string, lang: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const { segment } of new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text)) {
    if (SAYABLE.test(piece) && SAYABLE.test(segment) && (piece + segment).trim().length > PIECE_CHARS) {
      pieces.push(piece.trim());
      piece = "";
    }
    piece += segment;
  }
  pieces.push(piece.trim());
  return pieces;
}

function joined(sounds: Float32Array[]): Float32Array {
  const whole = new Float32Array(sounds.reduce((sum, s) => sum + s.length, 0));
  let at = 0;
  for (const sound of sounds) {
    whole.set(sound, at);
    at += sound.length;
  }
  return whole;
}

/** The piece's sound without the silence around the words. Nothing is added; sound without any loud window stays as it is. */
function trimmed(samples: Float32Array, rate: number, text: string): Float32Array {
  const size = Math.round(rate * WINDOW_SECONDS);
  const loudness: number[] = [];
  for (let at = 0; at < samples.length; at += size) {
    const window = samples.subarray(at, at + size);
    loudness.push(Math.sqrt(window.reduce((sum, v) => sum + v * v, 0) / window.length));
  }
  const floor = loudness.reduce((a, b) => Math.max(a, b), 0) * LOUD_SHARE;
  if (!floor) return samples;
  const first = loudness.findIndex((v) => v >= floor);
  const last = loudness.findLastIndex((v) => v >= floor);
  const tail = SENTENCE_END.test(text.trim()) ? TAIL_SENTENCE_SECONDS : TAIL_SECONDS;
  const from = Math.max(0, first * size - Math.round(rate * LEAD_SECONDS));
  const to = Math.min(samples.length, (last + 1) * size + Math.round(rate * tail));
  const cut = samples.slice(from, to);
  const fade = Math.min(Math.round(rate * FADE_SECONDS), cut.length);
  for (let i = 0; i < fade; i++) {
    if (from > 0) cut[i]! *= i / fade;
    if (to < samples.length) cut[cut.length - 1 - i]! *= i / fade;
  }
  return cut;
}

/** The error's kind only: its message could hold the text. */
const broken = (what: string, err: unknown) => new EngineError(500, `The voice on this computer ${what} (${(err as Error).name}).`);

export function createSpeaker(deps: Pick<TtsDeps, "files"> & Partial<TtsDeps>): Speaker {
  const d: TtsDeps = { load: loadVoice, repair: createRepair(), freeAfterMs: FREE_AFTER_MS, ...deps };
  let voice: Voice | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let rest: ReturnType<typeof setTimeout> | undefined;

  function drop(): void {
    const held = voice;
    voice = null;
    held?.close();
  }

  /** Runs `job` when everybody before is done; a caller who hangs up leaves the line. */
  async function inLine<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    const before = last;
    const turn = Promise.withResolvers<void>();
    last = turn.promise;
    clearTimeout(rest);
    try {
      await untilAborted(before, signal);
      return await job();
    } finally {
      void before.then(() => {
        turn.resolve();
        if (last !== turn.promise) return; // somebody still waits for the voice
        rest = setTimeout(drop, d.freeAfterMs);
        rest.unref();
      });
    }
  }

  async function voiceFor(signal: AbortSignal): Promise<Voice> {
    if (voice) return voice;
    const files = await untilAborted(d.files(signal), signal);
    signal.throwIfAborted();
    try {
      return (voice = await d.load(files).catch(async (err) => {
        const fresh = await untilAborted(d.repair("speak"), signal);
        if (!fresh) throw err;
        return d.load(fresh);
      }));
    } catch (err) {
      throw broken("could not be started", err);
    }
  }

  async function soundOf({ text, ...how }: Sentence, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const held = await voiceFor(signal);
    const sounds: Float32Array[] = [];
    let rate = 0; // one model, one rate
    for (const piece of piecesOf(text, how.lang)) {
      signal.throwIfAborted();
      let made: Awaited<ReturnType<Voice["say"]>>;
      try {
        made = await held.say(piece, how, () => !signal.aborted);
      } catch (err) {
        drop(); // a voice that failed inside is not used again
        signal.throwIfAborted();
        throw broken("could not say this", err);
      }
      signal.throwIfAborted(); // a stopped piece is cut short, so it is not sent
      if (!made.samples.length) {
        drop();
        throw new EngineError(500, "The voice on this computer made no sound.");
      }
      rate = made.rate;
      sounds.push(trimmed(made.samples, rate, piece));
    }
    return wavOf(joined(sounds), rate);
  }

  return {
    async speak(req) {
      const sentence = await sentenceOf(req);
      req.signal.throwIfAborted();
      const wav = await inLine(req.signal, () => soundOf(sentence, req.signal));
      return new Response(wav, { headers: { "content-type": "audio/wav" } });
    },
    warm: () => {
      const { signal } = new AbortController(); // nobody takes a warm-up back
      return inLine(signal, async () => void (await voiceFor(signal)));
    },
    // After whoever is speaking now: the model is not taken away under a sentence, nor kept when still loading.
    close: () => void last.then(() => {
      clearTimeout(rest);
      drop();
    }),
  };
}
