// The recogniser in a thread of its own: writing down a sentence takes up to seconds without a break, and the engine must
// answer meanwhile. The thread is this same program again (Bun.main), so a compiled one needs no second file.
import { EngineError, type Clip, type Recognizer } from "./local.types.ts";

type ToThread = { id: number; clip: Clip } | { id: number; cancel: true };
type FromThread = "ready" | { id: number; text: string } | { id: number; status: number | null; message: string };

const STOPPED = "Listening on this computer stopped unexpectedly; try again.";

/** The thread's side: `recognizer` does the work, messages come and go. */
export function serveThread(recognizer: Recognizer): void {
  const running = new Map<number, AbortController>();
  const answer = (m: FromThread) => postMessage(m);
  self.onmessage = async ({ data }: MessageEvent<ToThread>) => {
    if ("cancel" in data) return running.get(data.id)?.abort();
    const { id, clip } = data;
    const stop = new AbortController();
    running.set(id, stop);
    try {
      answer({ id, text: await recognizer.transcribe(clip, stop.signal) });
    } catch (err) {
      answer({ id, status: err instanceof EngineError ? err.status : null, message: err instanceof EngineError ? err.message : (err as Error).name });
    } finally {
      running.delete(id);
    }
  };
  answer("ready");
}

/** The engine's side. The thread starts with the first clip; when it dies the next clip starts another. */
export function threadRecognizer(start: () => Worker = () => new Worker(Bun.main, { argv: ["speech-engine"] })): Recognizer {
  let thread: { worker: Worker; ready: Promise<void>; end(why: string): void } | null = null;
  const waiting = new Map<number, PromiseWithResolvers<string>>();
  let ids = 0;

  function open() {
    const worker = start();
    const ready = Promise.withResolvers<void>();
    ready.promise.catch(() => undefined); // each waiting clip is told by `end`
    const mine = {
      worker,
      ready: ready.promise,
      end(why: string) {
        if (thread !== mine) return;
        thread = null;
        worker.terminate();
        ready.reject(new EngineError(500, why));
        for (const w of waiting.values()) w.reject(new EngineError(500, why));
        waiting.clear();
      },
    };
    worker.onmessage = ({ data }: MessageEvent<FromThread>) => {
      if (data === "ready") return ready.resolve();
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      if ("text" in data) w?.resolve(data.text);
      else w?.reject(data.status === null ? new Error(data.message) : new EngineError(data.status, data.message));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      mine.end(STOPPED);
    };
    worker.addEventListener("close", () => mine.end(STOPPED));
    return mine;
  }

  return {
    async transcribe(clip, signal) {
      signal.throwIfAborted();
      const { worker, ready } = (thread ??= open());
      const id = ++ids;
      const result = Promise.withResolvers<string>();
      waiting.set(id, result);
      const cancel = () => {
        waiting.delete(id);
        worker.postMessage({ id, cancel: true } satisfies ToThread);
        result.reject(signal.reason);
      };
      signal.addEventListener("abort", cancel, { once: true });
      void ready.then(() => signal.aborted || worker.postMessage({ id, clip } satisfies ToThread), () => undefined);
      try {
        return await result.promise;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    close: () => thread?.end("Listening on this computer is ending."),
  };
}
