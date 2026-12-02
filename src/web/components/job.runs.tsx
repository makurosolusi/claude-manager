import { useState } from "react";
import { DataTable, type Column } from "@/components/data.table.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { fetchJobRuns, JOBS_PATH, runTook, type JobRun } from "@/lib/jobs.client.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import type { JobRunsResponse } from "../../server/jobs.types.ts";

export const NO_RUNS = "No runs yet. The first one starts when the job is due.";
const TONE: Record<JobRun["status"], ToneKey> = { running: "info", ok: "success", failed: "danger", timeout: "danger", skipped: "neutral" };
const TEXT: Record<JobRun["status"], string> = { running: "Running", ok: "OK", failed: "Failed", timeout: "Timed out", skipped: "Skipped" };

/** Columns of the run history: status, start, duration, cost, summary and the session link (the session may be gone after a run). */
export const runColumns: Column<JobRun>[] = [
  { id: "run", header: "Run", primary: true, hideable: false, width: "w-20", cell: (r) => <span className="tabular-nums">#{r.n} <span className="text-xs text-muted-foreground">{r.id}</span></span> },
  { id: "status", header: "Result", cell: (r) => <ToneBadge tone={TONE[r.status]}>{TEXT[r.status]}</ToneBadge> },
  { id: "started", header: "Started", hideBelow: "sm", cell: (r) => <time dateTime={r.startedAt} className="whitespace-nowrap">{fmtTime(r.startedAt)}</time> },
  { id: "took", header: "Took", align: "right", hideBelow: "sm", cell: (r) => <span className="tabular-nums">{runTook(r)}</span> },
  { id: "cost", header: "Cost", align: "right", hideBelow: "md", cell: (r) => <span className="tabular-nums">{r.costUsd === undefined ? "—" : `$${r.costUsd.toFixed(2)}`}</span> },
  { id: "summary", header: "Summary", fill: true, cell: (r) => <span title={r.summary} className="block whitespace-normal break-words">{r.summary ?? "—"}</span> },
  { id: "session", header: "Session", align: "right", hideBelow: "md", cell: (r) => (r.managerId ? <a className="underline underline-offset-2" href={`#/sessions/${encodeURIComponent(r.managerId)}`}>Open</a> : "—") },
];

/** The newest runs of one job, with Load more for the older ones. */
export function JobRuns({ id, tick }: { id: string; tick: number }) {
  const first = useApi<JobRunsResponse>(`${JOBS_PATH}/${id}/runs`, {}, tick);
  const [more, setMore] = useState<{ items: JobRun[]; next?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = first.data ? [...first.data.items, ...(more?.items ?? [])] : undefined;
  const next = more ? more.next : first.data?.next;
  const loadMore = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const page = await fetchJobRuns(id, next);
      setMore({ items: [...(more?.items ?? []), ...page.items], next: page.next });
    } catch (e) {
      setProblem(couldnt("load more runs", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <DataTable label="Runs" rows={rows} columns={runColumns} rowKey={(r) => `${r.id}`} loading={first.loading && !first.data}
        error={first.error && !first.data ? new Error(couldnt("load the runs", first.error.message)) : undefined} empty={NO_RUNS} />
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {rows && next !== undefined && <div><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button></div>}
    </div>
  );
}
