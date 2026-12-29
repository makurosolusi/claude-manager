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
  close(): void;
}

/** The voice of the next piece: it answers `POST /v1/audio/speech` as a whole. */
export interface Speaker {
  speak(req: Request): Promise<Response>;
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
