// What the parts of the speech engine say to each other (docs/plans/speech-local-t2258.md).

/** A recording to write down, as it came in. */
export interface Clip {
  bytes: Uint8Array;
  mime?: string;
  /** "id", "en-US", ...; Indonesian when missing. */
  language?: string;
  /** Words that are likely to be heard. */
  prompt?: string;
}

export interface Recognizer {
  /** The words of the clip, "" for silence. Rejects with an `EngineError`, or with the signal's reason. */
  transcribe(clip: Clip, signal: AbortSignal): Promise<string>;
  /** Words while they are spoken: `onWords` gets the whole text of the turn each time it changed. Files that are not here are not fetched. */
  live(o: { language?: string; prompt?: string }, onWords: (text: string) => void): Promise<LiveListening>;
  /** Loads the model of a language and keeps it as long as a recording would. Files that are not here are not fetched. */
  warm(o: { language?: string }): Promise<void>;
  close(): void;
}

/** One live session; it must be closed. After a rejection it is over. */
export interface LiveListening {
  /** 16 kHz mono; resolves once it is read. */
  push(sound: Float32Array): Promise<void>;
  /** The final text of the turn; the next sound begins a new one. */
  commit(): Promise<string>;
  close(): void;
}

/** The voice of the next piece: it answers `POST /v1/audio/speech` as a whole. */
export interface Speaker {
  speak(req: Request): Promise<Response>;
  /** Loads the voice and keeps it as long as a sentence would. */
  warm(): Promise<void>;
  close(): void;
}

/** Answers `POST /v1/voice`. */
export interface VoicePrinter {
  /** The voice of the recording as numbers ([] for too little speech) and the seconds of speech in it. */
  print(bytes: Uint8Array, mime: string | undefined, signal: AbortSignal): Promise<{ print: number[]; seconds: number }>;
  close(): void;
}

/** A failure the caller may read: its HTTP status and one plain sentence. */
export class EngineError extends Error {
  override name = "EngineError";
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** `work`, or the signal's reason as soon as it aborts; the work itself goes on. */
export function untilAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
