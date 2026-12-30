// A voice print of a short recording, by WeSpeaker through sherpa-onnx's addon: one recording after another, the model
// loaded at the first one. Neither the sound nor the numbers are written down or logged.
import { join } from "node:path";
import { decodeSound, UnreadableSound } from "./local.decode.ts";
import { createRepair, type Repair } from "./local.files.ts";
import { addonAt } from "./local.tts.ts";
import { EngineError, untilAborted, type VoicePrinter } from "./local.types.ts";

const MODEL = "wespeaker_en_voxceleb_resnet34_LM.onnx";
/** What `decodeSound` gives. */
const RATE = 16_000;
const FRAME = RATE / 50; // 20 ms
/** A frame is speech from this share of the loudest one's RMS. */
const LOUD_SHARE = 0.1;
/** A quiet gap up to this many frames (0.3 s) stays between the words. */
const GAP_FRAMES = 15;
const MAX_SPEECH = 5 * RATE;
const MIN_SPEECH = 0.3 * RATE;
/** The same rest as the voice (local.tts.ts). */
const FREE_AFTER_MS = 5 * 60_000;

export interface PrintModel {
  /** [] when the sound is too short for the model. */
  print(samples: Float32Array): number[];
  close(): void;
}

export interface VoicePrinterDeps {
  files(signal: AbortSignal): Promise<Record<string, string>>;
  load(files: Record<string, string>): Promise<PrintModel>;
  /** After a failed load: the files fetched again when one was wrong (local.files.ts), else null. */
  repair: Repair;
  /** The model leaves the memory after this long without a recording. */
  freeAfterMs: number;
}

export async function loadPrintModel(files: Record<string, string>): Promise<PrintModel> {
  const addon = addonAt(join(files["sherpa-onnx.tgz"]!, "sherpa-onnx.node"));
  let handle: unknown = addon.createSpeakerEmbeddingExtractor({ model: files[MODEL], numThreads: 2, debug: false, provider: "cpu" });
  return {
    print(samples) {
      const stream = addon.speakerEmbeddingExtractorCreateStream(handle);
      addon.acceptWaveformOnline(stream, { samples, sampleRate: RATE });
      addon.inputFinished(stream);
      if (!addon.speakerEmbeddingExtractorIsReady(handle, stream)) return [];
      return Array.from(addon.speakerEmbeddingExtractorComputeEmbedding(handle, stream, false) as Float32Array);
    },
    close() {
      handle = undefined; // the addon frees the model when its handle is collected
      setTimeout(() => Bun.gc(true), 0).unref();
    },
  };
}

/** The first 5 s of the speech: the loud frames and the short gaps between them. */
function speechOf(samples: Float32Array): Float32Array {
  const loudness: number[] = [];
  for (let at = 0; at < samples.length; at += FRAME) {
    const frame = samples.subarray(at, at + FRAME);
    loudness.push(Math.sqrt(frame.reduce((sum, v) => sum + v * v, 0) / frame.length));
  }
  const floor = loudness.reduce((a, b) => Math.max(a, b), 0) * LOUD_SHARE;
  const kept = new Float32Array(Math.min(samples.length, MAX_SPEECH));
  let size = 0;
  let last = -Infinity; // the loud frame before
  loudness.forEach((v, i) => {
    if (v <= floor) return;
    const from = (i - last - 1 <= GAP_FRAMES ? last + 1 : i) * FRAME;
    const piece = samples.subarray(from, Math.min((i + 1) * FRAME, from + kept.length - size));
    kept.set(piece, size);
    size += piece.length;
    last = i;
  });
  return kept.subarray(0, size);
}

/** The error's kind only: its message is not ours. */
const broken = (what: string, err: unknown) => new EngineError(500, `The voice check on this computer ${what} (${(err as Error).name}).`);

export function createVoicePrinter(deps: Pick<VoicePrinterDeps, "files"> & Partial<VoicePrinterDeps>): VoicePrinter {
  const d: VoicePrinterDeps = { load: loadPrintModel, repair: createRepair(), freeAfterMs: FREE_AFTER_MS, ...deps };
  let model: PrintModel | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let rest: ReturnType<typeof setTimeout> | undefined;

  function drop(): void {
    const held = model;
    model = null;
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
        if (last !== turn.promise) return; // somebody still waits for the model
        rest = setTimeout(drop, d.freeAfterMs);
        rest.unref();
      });
    }
  }

  async function modelFor(signal: AbortSignal): Promise<PrintModel> {
    if (model) return model;
    const files = await untilAborted(d.files(signal), signal);
    signal.throwIfAborted();
    try {
      return (model = await d.load(files).catch(async (err) => {
        const fresh = await untilAborted(d.repair("voice"), signal);
        if (!fresh) throw err;
        return d.load(fresh);
      }));
    } catch (err) {
      throw broken("could not be started", err);
    }
  }

  async function soundOf(bytes: Uint8Array, mime: string | undefined): Promise<Float32Array> {
    try {
      return await decodeSound(bytes, mime);
    } catch (err) {
      if (err instanceof UnreadableSound) throw new EngineError(415, "This recording can't be read here.");
      throw err;
    }
  }

  async function printOf(bytes: Uint8Array, mime: string | undefined, signal: AbortSignal): Promise<{ print: number[]; seconds: number }> {
    const speech = speechOf(await soundOf(bytes, mime));
    signal.throwIfAborted();
    const seconds = Math.round((speech.length / RATE) * 100) / 100;
    if (speech.length < MIN_SPEECH) return { print: [], seconds };
    const held = await modelFor(signal);
    try {
      const print = held.print(speech);
      if (!print.every(Number.isFinite)) throw new RangeError("not a number");
      return { print, seconds };
    } catch (err) {
      drop(); // a model that failed inside is not used again
      throw broken("could not compare this", err);
    }
  }

  return {
    print: (bytes, mime, signal) => inLine(signal, () => printOf(bytes, mime, signal)),
    // After whoever is being compared now.
    close: () => void last.then(() => {
      clearTimeout(rest);
      drop();
    }),
  };
}
