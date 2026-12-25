import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { WorkerRow, isBad, resultText, stopAllText } from "@/components/manager.session.worker.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { callThenRefresh, refreshWorkers } from "@/components/manager.session.worker.sync.ts";
import { stopAllWorkers, workerAction, workerErrorText, type WorkerResult, type WorkerVerb } from "@/lib/workers.client.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";
import type { WorkerView } from "../../host/workers.types.ts";

type Notes = Record<string, { text: string; bad: boolean }>;

const SAY = words(
  {
    skipped: "In a git operation, skipped unless forced:", force: "Force", done: "Done",
    title: "Stop all helpers?", all: "Stop all helpers", stopping: (n: number) => `${plural(n, "running helper")} will be stopped.`, running: (n: number) => plural(n, "running helper"),
    none: "No helpers yet", line: "They show here, live, when the manager hands out work.", helpers: "Helpers",
  },
  {
    skipped: "Sedang dalam operasi git, dilewati kecuali dipaksa:", force: "Paksa", done: "Selesai",
    title: "Hentikan semua pembantu?", all: "Hentikan semua pembantu", stopping: (n) => `${fmtInt(n)} pembantu yang berjalan akan dihentikan.`, running: (n) => `${fmtInt(n)} pembantu berjalan`,
    none: "Belum ada pembantu", line: "Pembantu muncul di sini, langsung, saat manager membagikan pekerjaan.", helpers: "Pembantu",
  },
);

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
      title={SAY().title}
      confirmLabel={SAY().all}
      body={
        <>
          <p>{SAY().stopping(running.length)}</p>
          {unsafe.length > 0 && (
            <>
              <p className="mt-2">{SAY().skipped}</p>
              <ul className="list-disc pl-5">{unsafe.map((w) => <li key={w.taskId} className="break-words">{w.description || w.type}</li>)}</ul>
              <label className="mt-2 flex items-center gap-2 max-sm:min-h-11">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> {SAY().force}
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

/** Background workers from the parent's list (one source of truth), with per-row and stop-all controls (none when the dashboard is read-only). */
export function LiveWorkers({ managerId, workers, readOnly, onWorkers, onMessage, pageSize }: { managerId: string; workers: WorkerView[]; readOnly: boolean; onWorkers?: (list: WorkerView[]) => void; /** "Message via manager": prefills, never sends. */ onMessage?: (w: WorkerView) => void; /** In a dock card: the rows show this many a page; counts and Stop all cover every one. */ pageSize?: number }) {
  const [notes, setNotes] = useState<Notes>({});
  const [busy, setBusy] = useState(false);
  const [stopAll, setStopAll] = useState(false);
  const [head, setHead] = useState<string | null>(null);
  const list = workers;
  const running = list.filter((w) => w.status === "running");
  // In pages the running ones come first, then the newest, so Stop is on page 1; a row never moves under his hand.
  const rows = pageSize ? [...list].sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || b.startedAt.localeCompare(a.startedAt)) : list;
  const box = useRef<HTMLUListElement>(null);
  const keys = useStill(rows.map((w) => w.taskId), () => (pageSize ? box.current : null));
  const paged = usePager(inKeyOrder(rows, keys, (w) => w.taskId), pageSize ?? Math.max(1, list.length));
  // A remount (sheet reopened, tab switched) must not show what the page last heard; refetch once on mount.
  useEffect(() => { if (onWorkers) void refreshWorkers(managerId, onWorkers); }, [managerId]);

  // The action's own result is shown first; a refetch that then fails only adds a note, it never turns a success into a failure.
  const run = async (call: () => Promise<{ results: WorkerResult[] }>, onDone: (r: WorkerResult[], note: string) => void, onFail: (text: string) => void) => {
    setBusy(true);
    try {
      const { results, note } = await callThenRefresh(call, managerId, onWorkers);
      onDone(results, note);
    } catch (err) {
      onFail(workerErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  const act = (taskId: string, verb: WorkerVerb, force?: boolean) =>
    run(
      () => workerAction(managerId, taskId, verb, force),
      (r, note) => setNotes((n) => ({ ...n, [taskId]: { text: (r[0] ? resultText(r[0]) : SAY().done) + note, bad: !!r[0] && isBad(r[0]) } })),
      (text) => setNotes((n) => ({ ...n, [taskId]: { text, bad: true } })),
    );
  const all = (force: boolean) => {
    setStopAll(false);
    return run(
      () => stopAllWorkers(managerId, force),
      (r, note) => setHead(stopAllText(r) + note),
      setHead,
    );
  };

  if (list.length === 0) return <EmptyState icon={Users} title={SAY().none} line={SAY().line} size="compact" />;
  return (
    <>
      {!readOnly && (
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
          <span className="text-xs text-muted-foreground">{SAY().running(running.length)}</span>
          <Button size="sm" variant="outline" disabled={busy || running.length === 0} onClick={() => setStopAll(true)} className="max-sm:min-h-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{SAY().all}</Button>
        </div>
      )}
      {head && <p role="status" className="border-b px-4 py-1.5 text-xs break-words text-muted-foreground">{head}</p>}
      <ul ref={box} className="flex flex-col divide-y">
        {paged.visible.map((w) => <WorkerRow key={w.taskId} worker={w} readOnly={readOnly} busy={busy} note={notes[w.taskId]} onAct={(verb, force) => act(w.taskId, verb, force)} onMessage={onMessage && (() => onMessage(w))} />)}
      </ul>
      <Pager {...paged.pager} label={SAY().helpers} className="px-4 py-1" />
      {stopAll && <StopAllDialog workers={list} busy={busy} onConfirm={all} onCancel={() => setStopAll(false)} />}
    </>
  );
}
