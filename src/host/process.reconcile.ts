import { pidAlive } from "../storage/file.lock.owner.ts";
import { listProcesses } from "./crash.recovery.ts";
import { endFinishedWorkers } from "./workers.ended.ts";
import type { ProcRow } from "./shells.liveness.ts";
import type { WorkerRegistry } from "./workers.registry.ts";

// Dashboard rows must not outlive the processes they stand for. A background shell or worker whose end event was missed would
// show as running (then stalled) for hours; the host's tick checks the process table instead. It only reads: nothing is signalled.

/** One manager's workers and shells with the pid of the CLI process that runs them (null: no child or terminal now). */
export interface ProcessEntry { id: string; workers: WorkerRegistry | undefined; cliPid: number | null }

/** The process table and the liveness probe; injectable so a test needs no real process. */
export interface ProcessProbe { scan: () => readonly ProcRow[]; alive: (pid: number) => boolean }
export const REAL_PROBE: ProcessProbe = { scan: listProcesses, alive: pidAlive };

/**
 * Per manager: with its process gone, every running worker and shell it held is finished (by the host, now). With it alive,
 * each open shell is looked up in the process table; one whose process vanished is finished. Returns the ids changed.
 */
export function reconcileProcesses(entries: readonly ProcessEntry[], now: number, probe: ProcessProbe, log: (line: string) => void): string[] {
  const changed: string[] = [];
  let table: readonly ProcRow[] | undefined;
  const scan = () => (table ??= probe.scan());
  for (const { id, workers, cliPid } of entries) {
    if (!workers) continue;
    try {
      workers.closeBeats(true); // an ended worker whose beat still says working or stalled (old records too)
      const gone = cliPid === null || !probe.alive(cliPid);
      let n = 0;
      if (gone) {
        n += workers.shells.endAll(now);
        for (const w of workers.list()) if (w.status === "running" || w.status === "stopping") n += workers.markControlled(w.taskId, "stopped", "host") ? 1 : 0;
      } else {
        n += workers.shells.reconcile(now, scan, cliPid);
        // Workers carry no pid: their own transcript tells whether they ended. Async, so this tick does not wait for the reads.
        void endFinishedWorkers(workers, log).catch((err: unknown) => log(`reconcile: manager ${id}: worker end check failed: ${err instanceof Error ? err.message : String(err)}`));
      }
      if (n > 0) { changed.push(id); log(`reconcile: manager ${id}: ${n} background item(s) marked finished, their process is gone`); }
    } catch (err) {
      log(`reconcile: manager ${id}: process check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return changed;
}
