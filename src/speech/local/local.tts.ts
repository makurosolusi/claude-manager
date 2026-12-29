// Speaks with Supertonic 3 through sherpa-onnx's addon: one sentence after another, the voice loaded at the first one.
import { join } from "node:path";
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

export interface Voice {
  /** `keepGoing` is asked after each part; false stops the rest. */
  say(text: string, o: { sid: number; speed: number; lang: string }, keepGoing: () => boolean): Promise<{ samples: Float32Array; rate: number }>;
  close(): void;
}

export interface TtsDeps {
  files(signal: AbortSignal): Promise<Record<string, string>>;
  load(files: Record<string, string>): Promise<Voice>;
}

// A native library is loaded once in a process, so what it gave is kept for the next voice.
const addons = new Map<string, any>();

function addonAt(path: string): any {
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
  if (typeof input !== "string" || !input.trim()) throw new EngineError(400, "There is nothing to say.");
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

/** The error's kind only: its message could hold the text. */
const broken = (what: string, err: unknown) => new EngineError(500, `The voice on this computer ${what} (${(err as Error).name}).`);

export function createSpeaker(deps: Pick<TtsDeps, "files"> & Partial<TtsDeps>): Speaker {
  const d: TtsDeps = { load: loadVoice, ...deps };
  let voice: Voice | null = null;
  let last: Promise<unknown> = Promise.resolve();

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
    try {
      await untilAborted(before, signal);
      return await job();
    } finally {
      void before.then(() => turn.resolve());
    }
  }

  async function voiceFor(signal: AbortSignal): Promise<Voice> {
    if (voice) return voice;
    const files = await untilAborted(d.files(signal), signal);
    signal.throwIfAborted();
    try {
      return (voice = await d.load(files));
    } catch (err) {
      throw broken("could not be started", err);
    }
  }

  async function soundOf({ text, ...how }: Sentence, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const held = await voiceFor(signal);
    signal.throwIfAborted();
    let made: Awaited<ReturnType<Voice["say"]>>;
    try {
      made = await held.say(text, how, () => !signal.aborted);
    } catch (err) {
      drop(); // a voice that failed inside is not used again
      signal.throwIfAborted();
      throw broken("could not say this", err);
    }
    signal.throwIfAborted(); // a stopped sentence is cut short, so it is not sent
    if (!made.samples.length) {
      drop();
      throw new EngineError(500, "The voice on this computer made no sound.");
    }
    return wavOf(made.samples, made.rate);
  }

  return {
    async speak(req) {
      const sentence = await sentenceOf(req);
      req.signal.throwIfAborted();
      const wav = await inLine(req.signal, () => soundOf(sentence, req.signal));
      return new Response(wav, { headers: { "content-type": "audio/wav" } });
    },
    // After whoever is speaking now: the model is not taken away under a sentence, nor kept when still loading.
    close: () => void last.then(drop),
  };
}
