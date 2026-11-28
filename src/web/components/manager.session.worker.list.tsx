import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { WorkerRow, resultText } from "@/components/manager.session.worker.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { listWorkers, stopAllWorkers, workerAction, workerErrorText, type WorkerResult, type WorkerVerb } from "@/lib/workers.client.ts";
import type { WorkerView } from "../../host/workers.types.ts";

type Notes = Record<string, { text: string; bad: boolean }>;

/** Stop-all confirm: counts the running workers, names the unsafe ones (skipped unless "Force" is ticked). */
export function StopAllDialog({ workers, busy, onConfirm, onCancel }: { workers: WorkerView[]; busy: boolean; onConfirm: (force: boolean) => void; onCancel: () => void }) {
  const [force, setForce] = useState(false);
  const running = workers.filter((w) => w.status === "running");
  const unsafe = running.filter((w) => w.unsafe);
  return (
    <ConfirmDialog
      open
      destructive
      busy={busy}
      title="Stop all workers?"
      confirmLabel="Stop all"
      body={
        <>
          <p>{plural(running.length, "running worker")} will be stopped.</p>
          {unsafe.length > 0 && (
            <>
              <p className="mt-2">In a git operation, skipped unless forced:</p>
              <ul className="list-disc pl-5">{unsafe.map((w) => <li key={w.taskId} className="break-words">{w.description || w.type}</li>)}</ul>
              <label className="mt-2 flex items-center gap-2 max-sm:min-h-11">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Force
              </label>
            </>
          )}
        </>
      }
      onConfirm={() => onConfirm(force)}
      onCancel={onCancel}
    />
  );
}

/** Quiet period before a burst of worker-related events becomes one refetch. */
export const WORKER_REFRESH_MS = 400;

/** Refetches the worker list into the parent; a host that is down or erroring just leaves the list as it was. */
export async function refreshWorkers(managerId: string, onWorkers: (list: WorkerView[]) => void, fetchList: typeof listWorkers = listWorkers): Promise<void> {
  try {
    onWorkers((await fetchList(managerId)).workers);
  } catch {
    // Best effort: the next event, action or reload fetches again, and the rail keeps its last state meanwhile.
  }
}

/** Debounced `refreshWorkers`: any number of `poke()`s inside the window make one fetch. */
export function createWorkerSync(managerId: string, onWorkers: (list: WorkerView[]) => void, ms = WORKER_REFRESH_MS, fetchList: typeof listWorkers = listWorkers) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  const poke = () => {
    cancel();
    timer = setTimeout(() => { timer = null; void refreshWorkers(managerId, onWorkers, fetchList); }, ms);
  };
  return { poke, cancel };
}

/** Background workers from the parent's list (one source of truth), with per-row and stop-all controls (none when the dashboard is read-only). */
export function LiveWorkers({ managerId, workers, readOnly, onWorkers }: { managerId: string; workers: WorkerView[]; readOnly: boolean; onWorkers?: (list: WorkerView[]) => void }) {
  const [notes, setNotes] = useState<Notes>({});
  const [busy, setBusy] = useState(false);
  const [stopAll, setStopAll] = useState(false);
  const [head, setHead] = useState<string | null>(null);
  const list = workers;
  const running = list.filter((w) => w.status === "running");
  // A remount (sheet reopened, tab switched) must not show what the page last heard; refetch once on mount.
  useEffect(() => { if (onWorkers) void refreshWorkers(managerId, onWorkers); }, [managerId]);

  const run = async (call: () => Promise<{ results: WorkerResult[] }>, onDone: (r: WorkerResult[]) => void, onFail: (text: string) => void) => {
    setBusy(true);
    try {
      onDone((await call()).results);
      onWorkers?.((await listWorkers(managerId)).workers);
    } catch (err) {
      onFail(workerErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  const act = (taskId: string, verb: WorkerVerb, force?: boolean) =>
    run(
      () => workerAction(managerId, taskId, verb, force),
      (r) => setNotes((n) => ({ ...n, [taskId]: { text: r[0] ? resultText(r[0]) : "Done", bad: r[0]?.outcome === "refused" } })),
      (text) => setNotes((n) => ({ ...n, [taskId]: { text, bad: true } })),
    );
  const all = (force: boolean) => {
    setStopAll(false);
    return run(
      () => stopAllWorkers(managerId, force),
      (r) => setHead(`Stopped ${r.filter((x) => x.outcome === "stopped").length}, refused ${r.filter((x) => x.outcome === "refused").length}`),
      setHead,
    );
  };

  if (list.length === 0) return <p className="p-4 text-sm text-muted-foreground">No workers yet. They show here when the manager delegates.</p>;
  return (
    <>
      {!readOnly && (
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
          <span className="text-xs text-muted-foreground">{plural(running.length, "running worker")}</span>
          <Button size="sm" variant="outline" disabled={busy || running.length === 0} onClick={() => setStopAll(true)} className="max-sm:min-h-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">Stop all</Button>
        </div>
      )}
      {head && <p role="status" className="border-b px-4 py-1.5 text-xs break-words text-muted-foreground">{head}</p>}
      <ul className="flex flex-col divide-y">
        {list.map((w) => <WorkerRow key={w.taskId} worker={w} readOnly={readOnly} busy={busy} note={notes[w.taskId]} onAct={(verb, force) => act(w.taskId, verb, force)} />)}
      </ul>
      {stopAll && <StopAllDialog workers={list} busy={busy} onConfirm={all} onCancel={() => setStopAll(false)} />}
    </>
  );
}
