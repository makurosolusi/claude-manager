// Writes down recordings, one after another, and beside them what is being spoken (local.live.ts): waits for the files,
// decodes, picks the model of the language and keeps it.
import { decodeSound, UnreadableSound } from "./local.decode.ts";
import { createRepair, readyFiles, type Repair } from "./local.files.ts";
import { createLive } from "./local.live.ts";
import { LISTEN_SETS, type LocalSet } from "./local.pins.ts";
import { loadTinyasr, type Model } from "./local.tinyasr.ts";
import { EngineError, untilAborted, type Recognizer } from "./local.types.ts";
import { createFilesWaiter, type FilesWaiterDeps } from "./local.wait.ts";

const RATE = 16_000;
/** Sound given to the model at once; between two parts a caller who hung up is noticed. */
const PART = RATE;
const MAX_SECONDS = 2 * 60 * 60;
const CONTEXT_WORDS = 60;
/** "Holds speech": this many frames of 20 ms louder than about -40 dB. Too low costs one more try, too high an answer. */
const FRAME = RATE / 50;
const LOUD_RMS = 0.01;
const LOUD_FRAMES = 15;

export const LANGUAGES_SENTENCE = "This computer listens to Indonesian, Malay, English, Spanish, Italian and Portuguese (id, ms, en, es, it, pt).";

interface OwnDeps {
  readyFiles: FilesWaiterDeps["readyFiles"];
  decode(bytes: Uint8Array, mime?: string): Promise<Float32Array>;
  load(files: Record<string, string>): Promise<Model>;
  /** The files fetched again when one was wrong, else null (local.files.ts). */
  repair: Repair;
  /** Rest after which an unused model is freed. Absent: it stays as long as the engine lives (which ends by itself when unused, local.engine.ts), so the next word never waits for it. */
  freeAfterMs?: number;
}
export type AsrDeps = OwnDeps & FilesWaiterDeps;

const REAL: Omit<OwnDeps, "repair"> = { readyFiles, decode: decodeSound, load: loadTinyasr };

/** The model a language needs; an unknown one is refused with the names of those we have. */
function placeOf(language: string | undefined): { set: "listen" | "listen-en"; code: string } {
  const code = language?.trim().toLowerCase().split(/[-_]/)[0] || "id";
  if (!Object.hasOwn(LISTEN_SETS, code)) throw new EngineError(400, LANGUAGES_SENTENCE);
  return { set: LISTEN_SETS[code]!, code };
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

/** A loaded model, shared by the recording in work and the live sessions; it rests when the last of them is done. */
interface Held { model: Promise<Model>; users: number; failed: boolean; rest?: Timer }

export function createRecognizer(deps: Partial<AsrDeps> = {}): Recognizer {
  const d: OwnDeps = { ...REAL, repair: createRepair(), ...deps };
  const models = new Map<LocalSet, Held>();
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

  async function load(set: LocalSet, files: Record<string, string>): Promise<Model> {
    const sound = (await d.repair(set, "unpacked")) ?? files; // a model that is not what was fetched never reaches the engine
    try {
      return await d.load(sound);
    } catch (err) {
      const fresh = await d.repair(set);
      if (!fresh) throw err;
      return d.load(fresh);
    }
  }

  /** Everybody who takes a model calls `release`, or `broken` when it failed inside. */
  function take(set: LocalSet, files: Record<string, string>) {
    let held = models.get(set);
    if (!held) models.set(set, (held = { model: load(set, files), users: 0, failed: false }));
    const mine = held;
    clearTimeout(mine.rest);
    mine.users++;
    const current = () => models.get(set) === mine;
    return {
      model: mine.model,
      failed: () => mine.failed,
      broken() {
        mine.failed = true;
        if (current()) free(set);
      },
      release() {
        if (--mine.users || !current() || d.freeAfterMs === undefined) return;
        mine.rest = setTimeout(() => free(set), d.freeAfterMs);
        mine.rest.unref();
      },
    };
  }

  /** For who does not wait for a download. */
  function takeReady(set: LocalSet) {
    const files = d.readyFiles(set);
    if (!files) throw new EngineError(503, "The files for listening on this computer are not here yet.");
    return take(set, files);
  }

  async function listen(set: LocalSet, code: string, files: Record<string, string>, sound: Float32Array, context: string, signal: AbortSignal): Promise<string> {
    const held = take(set, files);
    let text = "";
    try {
      const run = (await held.model).start(code, context);
      for (let at = 0; at < sound.length && !signal.aborted; at += PART) {
        run.push(sound.subarray(at, at + PART));
        await Bun.sleep(0); // a breath: messages are read here, and live words get their turn
        if (held.failed()) throw new Error("the listening model failed"); // in a live session meanwhile
      }
      if (!signal.aborted) text = run.finish();
      run.free();
    } catch (err) {
      held.broken();
      throw err;
    } finally {
      held.release();
    }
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
    async live({ language, prompt }, onWords) {
      const { set, code } = placeOf(language);
      const held = takeReady(set);
      try {
        const model = await held.model;
        return createLive({ start: () => model.live(code, contextOf(prompt)), ...held }, onWords);
      } catch (err) {
        held.broken();
        held.release();
        throw err;
      }
    },
    async warm({ language }) {
      const held = takeReady(placeOf(language).set);
      try {
        await held.model;
      } catch (err) {
        held.broken();
        throw err;
      } finally {
        held.release();
      }
    },
    close: () => [...models.keys()].forEach(free),
  };
}
