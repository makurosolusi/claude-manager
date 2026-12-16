import type { Database } from "bun:sqlite";
import { SWEEP_INTERVAL_MS } from "./config.ts";
import { purgeTrash } from "./items.admin.store.ts";

/** Purges expired trash now, then every SWEEP_INTERVAL_MS. Returns a function that stops the timer. A failed sweep is logged and retried next hour. */
export function startTrashSweep(db: Database, log: (line: string) => void = console.log): () => void {
  const run = () => {
    try {
      const n = purgeTrash(db);
      if (n > 0) log(`trash sweep: purged ${n} item(s)`);
    } catch (e) {
      log(`ERROR trash sweep failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  };
  run();
  const timer = setInterval(run, SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
