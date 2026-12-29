// The recogniser in a thread of its own: writing down a sentence takes up to seconds without a break, and the engine must
// answer meanwhile. The thread is this same program again (Bun.main), so a compiled one needs no second file.
import { EngineError, type Clip, type LiveListening, type Recognizer } from "./local.types.ts";

/** What a live session is asked, each with an answer of its own; `live` is the session. */
type LiveAsk = { open: { language?: string; prompt?: string } } | { sound: Float32Array } | { commit: true };
type ToThread = { id: number; clip: Clip } | { id: number; warm: { language?: string } } | { id: number; cancel: true } | ({ id: number; live: number } & LiveAsk) | { live: number; close: true };
type FromThread = "ready" | { id: number; text: string } | { id: number; status: number | null; message: string } | { live: number; words: string };

const STOPPED = "Listening on this computer stopped unexpectedly; try again.";

/** The thread's side: `recognizer` does the work, messages come and go. */
export function serveThread(recognizer: Recognizer): void {
  const running = new Map<number, AbortController>();
  const lives = new Map<number, Promise<LiveListening>>();
  const answer = (m: FromThread) => postMessage(m);

  async function ofLive(live: number, m: LiveAsk): Promise<string> {
    if ("open" in m) lives.set(live, recognizer.live(m.open, (words) => answer({ live, words })));
    const session = await lives.get(live);
    if (!session) throw new Error("the live session is closed");
    if ("sound" in m) await session.push(m.sound);
    return "commit" in m ? session.commit() : "";
  }

  async function done(m: Extract<ToThread, { clip: Clip } | { warm: object } | LiveAsk>, signal: AbortSignal): Promise<string> {
    if ("live" in m) return ofLive(m.live, m);
    if ("clip" in m) return recognizer.transcribe(m.clip, signal);
    await recognizer.warm(m.warm);
    return "";
  }

  self.onmessage = async ({ data }: MessageEvent<ToThread>) => {
    if ("close" in data) {
      const session = lives.get(data.live);
      lives.delete(data.live);
      return session?.then((s) => s.close(), () => undefined); // it never opened: who asked for it was told
    }
    if ("cancel" in data) return running.get(data.id)?.abort();
    const { id } = data;
    const stop = new AbortController();
    running.set(id, stop);
    try {
      answer({ id, text: await done(data, stop.signal) });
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
  const listeners = new Map<number, (text: string) => void>();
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
      if ("words" in data) return listeners.get(data.live)?.(data.words);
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
    async live(o, onWords) {
      const mine = (thread ??= open());
      const live = ++ids;
      /** Posted in the order asked. A thread that died takes its sessions along. */
      const ask = (m: LiveAsk): Promise<string> => {
        if (thread !== mine) return Promise.reject(new EngineError(500, STOPPED));
        const id = ++ids;
        const result = Promise.withResolvers<string>();
        waiting.set(id, result);
        void mine.ready.then(() => mine.worker.postMessage({ id, live, ...m } satisfies ToThread), () => undefined);
        return result.promise;
      };
      const close = () => {
        listeners.delete(live);
        if (thread === mine) mine.worker.postMessage({ live, close: true } satisfies ToThread);
      };
      listeners.set(live, onWords);
      try {
        await ask({ open: o });
      } catch (err) {
        close();
        throw err;
      }
      return { push: async (sound) => void (await ask({ sound })), commit: () => ask({ commit: true }), close };
    },
    async warm(o) {
      const { worker, ready } = (thread ??= open());
      const id = ++ids;
      const result = Promise.withResolvers<string>();
      waiting.set(id, result);
      void ready.then(() => worker.postMessage({ id, warm: o } satisfies ToThread), () => undefined);
      await result.promise;
    },
    close: () => thread?.end("Listening on this computer is ending."),
  };
}
