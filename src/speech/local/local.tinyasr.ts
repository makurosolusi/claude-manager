// tinyasr's WebAssembly behind three calls: load a model, push sound, read words. One thread, no imports but a clock.

/** One recording being written down. */
export interface Transcription {
  /** 16 kHz mono; may write down what is complete so far. */
  push(sound: Float32Array): void;
  /** The whole text. */
  finish(): string;
  free(): void;
}

/** One turn being written down while it is spoken; it corrects itself. */
export interface LiveTranscription {
  /** 16 kHz mono. The whole words so far, or null when they did not change. */
  push(sound: Float32Array): string | null;
  /** The final text. */
  finish(): string;
  free(): void;
}

/** A loaded model; its memory goes when nothing refers to it any more. */
export interface Model {
  start(language: string, context: string): Transcription;
  live(language: string, context: string): LiveTranscription;
}

const ERROR_BYTES = 512;
const BEAM = 4;
/** Live words must keep up with the speaker, also on a busy computer: 4 times as fast as speech, 5.3 % wrong words (measured on 40 clips). */
const LIVE_BEAM = 1;
const LOW_CPU = 1;
/** tinyasr's own default: a higher one bends other words towards the context. */
const DEFAULT_SCORE = 0;

type Pointer = number;
interface Exports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(bytes: number): Pointer;
  tinyasr_dealloc(at: Pointer, bytes: number): void;
  tinyasr_load(asr: Pointer, asrBytes: number, vad: Pointer, vadBytes: number, err: Pointer, errBytes: number): Pointer;
  tinyasr_file_new(model: Pointer, language: Pointer, beam: number, err: Pointer, errBytes: number): Pointer;
  tinyasr_file_set_context(file: Pointer, title: Pointer, description: Pointer, caption: Pointer, score: number): void;
  tinyasr_file_push(file: Pointer, sound: Pointer, samples: number): void;
  tinyasr_file_finish(file: Pointer): void;
  tinyasr_file_next(file: Pointer): Pointer;
  tinyasr_file_free(file: Pointer): void;
  tinyasr_session_new(model: Pointer, language: Pointer, clock: Pointer, beam: number, lowCpu: number, err: Pointer, errBytes: number): Pointer;
  tinyasr_session_set_context(session: Pointer, title: Pointer, description: Pointer, caption: Pointer, score: number): void;
  tinyasr_session_push(session: Pointer, sound: Pointer, samples: number): Pointer;
  tinyasr_session_finish(session: Pointer): Pointer;
  tinyasr_session_free(session: Pointer): void;
}

interface Word { text: string; join?: boolean }
const joined = (words: Word[]): string => words.reduce((all, w) => all + (w.join || !all ? "" : " ") + w.text, "").trim();

/** Puts a session's events (tinyasr.h) together: committed words stay, the partial after them is replaced each time. */
export function createLiveText() {
  let committed: Word[] = [];
  let partial: Word[] = [];
  let shown = "";
  return {
    /** The whole words so far, or null when these events changed nothing. */
    take(events: { type: string; words?: Word[]; open?: Word[]; tail?: Word[] }[]): string | null {
      for (const e of events) {
        if (e.type === "commit") committed.push(...(e.words ?? []));
        else if (e.type === "replace") committed = e.words ?? [];
        else if (e.type !== "partial") continue;
        partial = [...(e.open ?? []), ...(e.tail ?? [])]; // committed words were in the partial before: it comes anew after them
      }
      const now = joined([...committed, ...partial]);
      if (now === shown) return null;
      return (shown = now);
    },
    final: () => joined(committed),
  };
}

/** `files`: the record of a listening set, by name (local.pins.ts). */
export async function loadTinyasr(files: Record<string, string>): Promise<Model> {
  const pathOf = (end: RegExp): string => {
    const name = Object.keys(files).find((n) => end.test(n));
    if (!name) throw new Error(`the listening files lack ${end.source}`);
    return files[name]!;
  };
  const read = (end: RegExp) => Bun.file(pathOf(end)).bytes();
  const [code, asr, vad] = await Promise.all([read(/\.wasm$/), read(/\.tzf(\.gz)?$/), read(/\.onnx(\.gz)?$/)]);
  const { instance } = await WebAssembly.instantiate(code, { env: { now: () => performance.now() / 1000 } });
  const x = instance.exports as unknown as Exports;

  // The memory may move whenever the module allocates: a view is made anew for each use.
  const put = (bytes: Uint8Array): Pointer => {
    const at = x.tinyasr_alloc(bytes.length);
    new Uint8Array(x.memory.buffer).set(bytes, at);
    return at;
  };
  const text = (at: Pointer): string => {
    const memory = new Uint8Array(x.memory.buffer);
    return new TextDecoder().decode(memory.subarray(at, memory.indexOf(0, at)));
  };
  /** Runs `use` with `value` as a C string. */
  const withText = <T>(value: string, use: (at: Pointer) => T): T => {
    const bytes = new TextEncoder().encode(`${value.replaceAll("\0", " ")}\0`);
    const at = put(bytes);
    const result = use(at);
    x.tinyasr_dealloc(at, bytes.length);
    return result;
  };
  /** Runs `use` with the samples in the module's memory. */
  const withSound = <T>(sound: Float32Array, use: (at: Pointer) => T): T => {
    const at = put(new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength));
    const result = use(at);
    x.tinyasr_dealloc(at, sound.byteLength);
    return result;
  };

  const err = put(new Uint8Array(ERROR_BYTES));
  const asrAt = put(asr);
  const vadAt = put(vad);
  const model = x.tinyasr_load(asrAt, asr.length, vadAt, vad.length, err, ERROR_BYTES);
  if (!model) throw new Error(`the listening model can't be loaded: ${text(err)}`);
  x.tinyasr_dealloc(asrAt, asr.length);
  x.tinyasr_dealloc(vadAt, vad.length);

  return {
    start(language, context) {
      const file = withText(language, (at) => x.tinyasr_file_new(model, at, BEAM, err, ERROR_BYTES));
      if (!file) throw new Error(`the listening model can't start: ${text(err)}`);
      if (context) withText(context, (at) => x.tinyasr_file_set_context(file, at, 0, 0, DEFAULT_SCORE));
      let words = "";
      const drain = () => {
        for (let at; (at = x.tinyasr_file_next(file)); ) {
          for (const w of JSON.parse(text(at)) as Word[]) words += (w.join || !words ? "" : " ") + w.text;
        }
      };
      return {
        push(sound) {
          withSound(sound, (at) => x.tinyasr_file_push(file, at, sound.length));
          drain();
        },
        finish() {
          x.tinyasr_file_finish(file);
          drain();
          return words.trim();
        },
        free: () => x.tinyasr_file_free(file),
      };
    },
    live(language, context) {
      const session = withText(language, (at) => x.tinyasr_session_new(model, at, 0, LIVE_BEAM, LOW_CPU, err, ERROR_BYTES));
      if (!session) throw new Error(`the listening model can't start: ${text(err)}`);
      if (context) withText(context, (at) => x.tinyasr_session_set_context(session, at, 0, 0, DEFAULT_SCORE));
      const words = createLiveText();
      const take = (at: Pointer) => (at ? words.take(JSON.parse(text(at))) : null);
      return {
        push: (sound) => take(withSound(sound, (at) => x.tinyasr_session_push(session, at, sound.length))),
        finish() {
          take(x.tinyasr_session_finish(session));
          return words.final();
        },
        free: () => x.tinyasr_session_free(session),
      };
    },
  };
}
