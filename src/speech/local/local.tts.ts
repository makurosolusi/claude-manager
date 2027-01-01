// Speaks with Supertonic 3 through sherpa-onnx's addon: one sentence after another, the voice loaded at the first one.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAbbreviation } from "../../voice/voice.abbreviations.ts";
import { createRepair, type Repair } from "./local.files.ts";
import { EngineError, untilAborted, type Speaker } from "./local.types.ts";
import { wavOf } from "./local.wav.ts";

/** A voice's place here is its number (`sid`) in the model. */
export const VOICES = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"] as const;
export const SPEAK_LANGUAGES: readonly string[] = "en ko ja ar bg cs da de el es et fi fr hi hr hu id it lt lv nl pl pt ro ru sk sl sv tr uk vi".split(" ");

/** Raise it when a voice sounds different, so that cached voice samples are made again. */
export const VOICE_TAKE = "2";

const MAX_CHARS = 5_000;
const SPEED = 0.95;
const MIN_SPEED = 0.7;
const MAX_SPEED = 1.5;
/** Steps when the sound before still plays long enough, and when the listener would wait. */
const STEPS = 8;
const STEPS_QUICK = 6;
/** Room for a piece that takes longer than the pace says. */
const PACE_MARGIN = 1.25;
/** More than this of one request is not counted as still to be played: a long voice note is not played in this queue. */
const HEARD_MAX_MS = 30_000;
/** A request this long after the last sound begins a new answer: inside one, the next is already in line. */
const NEW_ANSWER_MS = 2_000;
/** A piece shorter than this takes a neighbouring sentence: one word alone is at times said twice. */
const SHORT_CHARS = 30;
/** Longer than the engine lives without use (3 minutes), so the voice stays as long as the engine does. */
const FREE_AFTER_MS = 5 * 60_000;
const SAYABLE = /[\p{L}\p{N}]/u;

// The model leaves about half a second of nothing before and after the words of each piece; it is cut to this.
const WINDOW_SECONDS = 0.01;
/** A window is loud from this share of the loudest one's RMS. */
const LOUD_SHARE = 0.03;
const LEAD_SECONDS = 0.06;
const FADE_SECONDS = 0.005;

// The rest after a piece, by its last mark; after a sentence or a question it grows a little with the piece's length.
const REST_SENTENCE_SECONDS = 0.36;
const REST_QUESTION_SECONDS = 0.55;
const REST_TRAILING_SECONDS = 0.55;
const REST_COLON_SECONDS = 0.33;
const REST_COMMA_SECONDS = 0.25;
const REST_SECONDS = 0.12;
const REST_PER_CHAR_SECONDS = 0.0012;
const REST_LENGTH_MAX_SECONDS = 0.16;
const CLOSERS = /[\p{Pe}\p{Pf}“"']+$/u;

// voice.bin: six int64 (voices and the size of each of the two blocks), then both blocks of float32, voice after voice.
const VOICE_HEADER = [10, 50, 256, 10, 8, 16];
const VOICE_BLOCKS = [50 * 256, 8 * 16];
const VOICE_HEADER_BYTES = VOICE_HEADER.length * 8;
const VOICE_BYTES = VOICE_HEADER_BYTES + VOICE_BLOCKS.reduce((sum, floats) => sum + VOICES.length * floats * 4, 0);
/** What a voice keeps of itself; the rest comes from F1 or M1, the clearest ones. */
const OWN_SHARE = 0.7;

export interface Voice {
  /** `keepGoing` is asked after each part; false stops the rest. */
  say(text: string, o: { sid: number; speed: number; lang: string; steps: number }, keepGoing: () => boolean): Promise<{ samples: Float32Array; rate: number }>;
  close(): void;
}

export interface TtsDeps {
  files(signal: AbortSignal): Promise<Record<string, string>>;
  load(files: Record<string, string>): Promise<Voice>;
  /** After a failed load: the files fetched again when one was wrong (local.files.ts), else null. */
  repair: Repair;
  /** The voice leaves the memory after this long without a sentence. */
  freeAfterMs: number;
  /** Milliseconds, to time the work and the playing. */
  now(): number;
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

/** The voice file with each voice but F1 and M1 mixed with the one of its kind; null when it is not the layout above. */
export function blended(file: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (file.length !== VOICE_BYTES) return null;
  const mixed = new Uint8Array(file);
  const own = new DataView(file.buffer, file.byteOffset, file.length); // the original numbers
  const out = new DataView(mixed.buffer);
  if (VOICE_HEADER.some((n, i) => own.getBigInt64(i * 8, true) !== BigInt(n))) return null;
  let block = VOICE_HEADER_BYTES;
  for (const floats of VOICE_BLOCKS) {
    for (let sid = 0; sid < VOICES.length; sid++) {
      const lead = VOICES.indexOf(VOICES[sid]!.startsWith("F") ? "F1" : "M1");
      if (sid === lead) continue;
      for (let i = 0; i < floats; i++) {
        const at = block + (sid * floats + i) * 4;
        const led = own.getFloat32(block + (lead * floats + i) * 4, true);
        out.setFloat32(at, OWN_SHARE * own.getFloat32(at, true) + (1 - OWN_SHARE) * led, true);
      }
    }
    block += VOICES.length * floats * 4;
  }
  return mixed;
}

/** Gives `use` the path of the mixed voices, there only meanwhile, as the addon takes nothing but a path. */
export async function withBlended<T>(path: string, use: (voices: string) => T): Promise<T> {
  let folder: string | undefined;
  let voices = path;
  try {
    const mixed = blended(await Bun.file(path).bytes());
    if (mixed) {
      folder = await mkdtemp(join(tmpdir(), "cm-voice-"));
      const copy = join(folder, "voice.bin");
      await writeFile(copy, mixed, { mode: 0o600 });
      voices = copy;
    }
  } catch (err) {
    console.warn(`voice: the voices are used unmixed (${(err as Error).name})`);
  }
  try {
    return use(voices);
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true }).catch((err) => console.warn(`voice: a temporary folder stayed (${(err as Error).name})`));
  }
}

export async function loadVoice(files: Record<string, string>): Promise<Voice> {
  const addon = addonAt(join(files["sherpa-onnx.tgz"]!, "sherpa-onnx.node"));
  let handle: unknown = await withBlended(files["voice.bin"]!, (voiceStyle) =>
    addon.createOfflineTts({
      model: {
        supertonic: {
          durationPredictor: files["duration_predictor.int8.onnx"],
          textEncoder: files["text_encoder.int8.onnx"],
          vectorEstimator: files["vector_estimator.int8.onnx"],
          vocoder: files["vocoder.int8.onnx"],
          ttsJson: files["tts.json"],
          unicodeIndexer: files["unicode_indexer.bin"],
          voiceStyle,
        },
        numThreads: navigator.hardwareConcurrency > 1 ? 2 : 1,
        debug: false,
        provider: "cpu",
      },
      maxNumSentences: 1,
    }),
  );
  return {
    async say(text, { sid, speed, lang, steps }, keepGoing) {
      const made = await addon.offlineTtsGenerateAsyncWithConfig(handle, {
        text,
        enableExternalBuffer: false,
        generationConfig: { sid, speed, numSteps: steps, extra: { lang } },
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

/** One sentence a piece, short ones joined. Marks alone are never a piece: they stay with a neighbour. */
function piecesOf(text: string, lang: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const { segment } of new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text)) {
    const mark = piece.trimEnd().length - 1; // the segmenter also ends a sentence after "dr." before a name
    if (SAYABLE.test(piece) && SAYABLE.test(segment) && piece.trim().length >= SHORT_CHARS && !(piece[mark] === "." && isAbbreviation(piece, mark))) {
      pieces.push(piece);
      piece = "";
    }
    piece += segment;
  }
  if (pieces.length && piece.trim().length < SHORT_CHARS) piece = pieces.pop()! + piece;
  pieces.push(piece);
  return pieces.map((p) => p.trim());
}

/** Seconds of rest after a piece. */
function restAfter(text: string): number {
  const end = text.replace(CLOSERS, "");
  const longer = Math.min(REST_LENGTH_MAX_SECONDS, text.length * REST_PER_CHAR_SECONDS);
  if (/(…|\.\.\.)$/.test(end)) return REST_TRAILING_SECONDS;
  if (/[.!。！।]$/.test(end)) return REST_SENTENCE_SECONDS + longer;
  if (/[?？؟]$/.test(end)) return REST_QUESTION_SECONDS + longer;
  if (end.endsWith(":")) return REST_COLON_SECONDS;
  return /[,;]$/.test(end) ? REST_COMMA_SECONDS : REST_SECONDS;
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

/** The piece's sound with little before the words and its rest after them; sound without any loud window stays as it is. */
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
  const from = Math.max(0, first * size - Math.round(rate * LEAD_SECONDS));
  const end = Math.min(samples.length, (last + 1) * size) + Math.round(rate * restAfter(text));
  const kept = samples.subarray(from, end);
  const out = new Float32Array(end - from); // what the model left short of the rest stays silent
  out.set(kept);
  const fade = Math.min(Math.round(rate * FADE_SECONDS), kept.length);
  for (let i = 0; i < fade; i++) {
    if (from > 0) out[i]! *= i / fade;
    if (end !== samples.length) out[kept.length - 1 - i]! *= i / fade;
  }
  return out;
}

/** The error's kind only: its message could hold the text. */
const broken = (what: string, err: unknown) => new EngineError(500, `The voice on this computer ${what} (${(err as Error).name}).`);

export function createSpeaker(deps: Pick<TtsDeps, "files"> & Partial<TtsDeps>): Speaker {
  const d: TtsDeps = { load: loadVoice, repair: createRepair(), freeAfterMs: FREE_AFTER_MS, now: () => performance.now(), ...deps };
  let voice: Voice | null = null;
  let heardUntil = 0; // when the sound made so far has been played
  let madeAt = 0; // when the last sound was finished
  let pace: number | null = null; // ms of work per character per step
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
    if (d.now() - madeAt > NEW_ANSWER_MS) heardUntil = 0; // nobody tells of a stop, so a new answer must not wait on an old one's sound
    const held = await voiceFor(signal);
    // Full quality only when it is ready before the sound made so far has run out.
    const steps = pace !== null && text.length * STEPS * pace * PACE_MARGIN < heardUntil - d.now() ? STEPS : STEPS_QUICK;
    const sounds: Float32Array[] = [];
    let rate = 0; // one model, one rate
    for (const piece of piecesOf(text, how.lang)) {
      signal.throwIfAborted();
      let made: Awaited<ReturnType<Voice["say"]>>;
      const started = d.now();
      try {
        made = await held.say(piece, { ...how, steps }, () => !signal.aborted);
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
      const took = (d.now() - started) / (piece.length * steps);
      pace = pace === null ? took : (pace + took) / 2;
      rate = made.rate;
      sounds.push(trimmed(made.samples, rate, piece));
    }
    const whole = joined(sounds);
    heardUntil = Math.max(d.now(), heardUntil) + Math.min((whole.length / rate) * 1000, HEARD_MAX_MS);
    madeAt = d.now();
    return wavOf(whole, rate);
  }

  return {
    async speak(req) {
      const sentence = await sentenceOf(req);
      req.signal.throwIfAborted();
      const wav = await inLine(req.signal, () => soundOf(sentence, req.signal)).catch((err) => {
        if (req.signal.aborted) heardUntil = 0; // he stopped listening: nothing is left to play
        throw err;
      });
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
