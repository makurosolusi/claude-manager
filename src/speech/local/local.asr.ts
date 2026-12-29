// Writes down recordings, one after another: waits for the files, decodes, picks the model of the language, frees it later.
import { decodeSound, UnreadableSound } from "./local.decode.ts";
import { readyFiles } from "./local.files.ts";
import type { LocalSet } from "./local.pins.ts";
import { loadTinyasr, type Model } from "./local.tinyasr.ts";
import { EngineError, untilAborted, type Recognizer } from "./local.types.ts";
import { createFilesWaiter, type FilesWaiterDeps } from "./local.wait.ts";

const RATE = 16_000;
/** Sound given to the model at once; between two parts a caller who hung up is noticed. */
const PART = RATE;
const MAX_SECONDS = 2 * 60 * 60;
const CONTEXT_WORDS = 60;
const FREE_AFTER_MS = 60_000;
/** "Holds speech": this many frames of 20 ms louder than about -40 dB. Too low costs one more try, too high an answer. */
const FRAME = RATE / 50;
const LOUD_RMS = 0.01;
const LOUD_FRAMES = 15;

const SETS: Readonly<Record<string, "listen" | "listen-en">> = { id: "listen", ms: "listen", en: "listen-en", es: "listen-en", it: "listen-en", pt: "listen-en" };
export const LANGUAGES_SENTENCE = "This computer listens to Indonesian, Malay, English, Spanish, Italian and Portuguese (id, ms, en, es, it, pt).";

interface OwnDeps {
  readyFiles: FilesWaiterDeps["readyFiles"];
  decode(bytes: Uint8Array, mime?: string): Promise<Float32Array>;
  load(files: Record<string, string>): Promise<Model>;
  freeAfterMs: number;
}
export type AsrDeps = OwnDeps & FilesWaiterDeps;

const REAL: OwnDeps = { readyFiles, decode: decodeSound, load: loadTinyasr, freeAfterMs: FREE_AFTER_MS };

/** The model a language needs; an unknown one is refused with the names of those we have. */
function placeOf(language: string | undefined): { set: "listen" | "listen-en"; code: string } {
  const code = language?.trim().toLowerCase().split(/[-_]/)[0] || "id";
  if (!Object.hasOwn(SETS, code)) throw new EngineError(400, LANGUAGES_SENTENCE);
  return { set: SETS[code]!, code };
}

export function holdsSpeech(sound: Float32Array): boolean {
  let loud = 0;
  for (let at = 0; at + FRAME <= sound.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += sound[i]! ** 2;
    if (sum > FRAME * LOUD_RMS ** 2 && ++loud >= LOUD_FRAMES) return true;
  }
  return false;
}

const contextOf = (prompt: string | undefined) => (prompt ?? "").split(/\s+/).filter(Boolean).slice(0, CONTEXT_WORDS).join(" ");

export function createRecognizer(deps: Partial<AsrDeps> = {}): Recognizer {
  const d: OwnDeps = { ...REAL, ...deps };
  const models = new Map<LocalSet, { model: Model; rest?: Timer }>();
  const filesOf = createFilesWaiter("listening", deps);
  let last: Promise<unknown> = Promise.resolve();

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

  function free(set: LocalSet): void {
    clearTimeout(models.get(set)?.rest);
    if (models.delete(set)) setTimeout(() => Bun.gc(true), 0).unref(); // its memory is big and nothing else asks for it soon
  }

  async function listen(set: LocalSet, code: string, files: Record<string, string>, sound: Float32Array, context: string, signal: AbortSignal): Promise<string> {
    let held = models.get(set);
    if (!held) models.set(set, (held = { model: await d.load(files) }));
    clearTimeout(held.rest);
    let text = "";
    try {
      const run = held.model.start(code, context);
      for (let at = 0; at < sound.length && !signal.aborted; at += PART) {
        run.push(sound.subarray(at, at + PART));
        await Bun.sleep(0); // a breath: messages are read here
      }
      if (!signal.aborted) text = run.finish();
      run.free();
    } catch (err) {
      free(set); // a module that failed inside is not used again
      throw err;
    }
    held.rest = setTimeout(() => free(set), d.freeAfterMs);
    held.rest.unref();
    signal.throwIfAborted();
    return text;
  }

  async function decode(bytes: Uint8Array, mime?: string): Promise<Float32Array> {
    try {
      return await d.decode(bytes, mime);
    } catch (err) {
      if (err instanceof UnreadableSound) throw new EngineError(415, `This recording can't be read here: ${err.message}.`);
      throw err;
    }
  }

  return {
    async transcribe(clip, signal) {
      signal.throwIfAborted();
      if (!clip.bytes.length) throw new EngineError(400, "The recording is empty.");
      const { set, code } = placeOf(clip.language);
      const files = await filesOf(set, signal);
      return inLine(signal, async () => {
        const sound = await decode(clip.bytes, clip.mime);
        if (sound.length > MAX_SECONDS * RATE) throw new EngineError(413, "A recording may be 2 hours long at most.");
        signal.throwIfAborted();
        const context = contextOf(clip.prompt);
        const text = await listen(set, code, files, sound, context, signal);
        if (text || set !== "listen" || !holdsSpeech(sound)) return text;
        const english = d.readyFiles("listen-en");
        return english ? listen("listen-en", "en", english, sound, context, signal) : text;
      });
    },
    close: () => [...models.keys()].forEach(free),
  };
}
