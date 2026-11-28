import type { Database } from "bun:sqlite";

/** Tail of each connection's write queue; settles (never rejects) once the last queued write is done. */
const tails = new WeakMap<Database, Promise<void>>();

/**
 * Runs `fn` after every write queued before it on `db` has finished: an in-process lock shared by sync's per-file
 * transaction (which awaits file reads between BEGIN and COMMIT) and the dashboard's session writes. bun:sqlite turns a
 * `db.transaction()` started inside an open BEGIN into a savepoint of it (see test/sessions.lock.test.ts), so without
 * this queue an archive or forget arriving mid-file would join the sync transaction and vanish if that file rolled back.
 * The returned promise carries `fn`'s result or error.
 */
export function withWriteLock<T>(db: Database, fn: () => T | Promise<T>): Promise<T> {
  const run = (tails.get(db) ?? Promise.resolve()).then(fn);
  // The queue only needs to know when `run` settled; its error reaches the caller through `run` itself.
  tails.set(db, run.then(() => undefined, () => undefined));
  return run;
}
