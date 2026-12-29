// Waiting for the files of a set while they are fetched: a caller waits as long as bytes arrive, but not for ever.
import { ensureFiles, readyFiles } from "./local.files.ts";
import type { LocalSet } from "./local.pins.ts";
import { EngineError, untilAborted } from "./local.types.ts";

const FILES_WAIT_MS = 120_000;
/** Files that stop arriving for this long are not waited for any more. */
const FILES_STALL_MS = 30_000;
const CHECK_MS = 250;

export interface FilesWaiterDeps {
  readyFiles(set: LocalSet): Record<string, string> | null;
  ensureFiles(set: LocalSet, o: { onProgress?: (done: number, total: number) => void }): Promise<Record<string, string>>;
  filesWaitMs: number;
  filesStallMs: number;
}

const REAL: FilesWaiterDeps = { readyFiles, ensureFiles, filesWaitMs: FILES_WAIT_MS, filesStallMs: FILES_STALL_MS };

/**
 * Gives the files of a set, fetched when missing. The download outlives the caller who asked for it: the next one goes
 * on from there. `what` names their use in the failure sentence ("listening", "speaking").
 */
export function createFilesWaiter(what: string, deps: Partial<FilesWaiterDeps> = {}): (set: LocalSet, signal: AbortSignal) => Promise<Record<string, string>> {
  const d: FilesWaiterDeps = { ...REAL, ...deps };
  const fetching = new Map<LocalSet, Fetching>();
  return async (set, signal) => {
    const ready = d.readyFiles(set);
    if (ready) return ready;
    let f = fetching.get(set);
    if (!f) {
      fetching.set(set, (f = new Fetching(what, set, d)));
      void f.files.catch(() => undefined).then(() => fetching.delete(set)); // each waiting caller gets the failure below
    }
    return f.wait(signal);
  };
}

/** One download that several callers may wait for, each at most `filesWaitMs` and only while bytes arrive. */
class Fetching {
  readonly files: Promise<Record<string, string>>;
  private done = -1;
  private movedAt = performance.now();

  constructor(private readonly what: string, set: LocalSet, private readonly d: FilesWaiterDeps) {
    this.files = d.ensureFiles(set, {
      onProgress: (done) => {
        if (done !== this.done) this.movedAt = performance.now();
        this.done = done;
      },
    });
  }

  async wait(signal: AbortSignal): Promise<Record<string, string>> {
    const since = performance.now();
    const tooLong = new AbortController();
    const check = setInterval(() => {
      const now = performance.now();
      if (now - since >= this.d.filesWaitMs || now - this.movedAt >= this.d.filesStallMs) tooLong.abort();
    }, Math.min(CHECK_MS, this.d.filesWaitMs / 4, this.d.filesStallMs / 4));
    try {
      return await untilAborted(this.files, AbortSignal.any([signal, tooLong.signal]));
    } catch (err) {
      signal.throwIfAborted();
      const why = tooLong.signal.aborted ? "" : ` ${(err as Error).message}`;
      throw new EngineError(503, `The files for ${this.what} on this computer are not here yet; try again in a moment.${why}`);
    } finally {
      clearInterval(check);
    }
  }
}
