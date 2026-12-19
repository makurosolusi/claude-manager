import { DataTable, type Column } from "@/components/data.table.tsx";
import { ShowMore, useRunPages } from "@/components/job.history.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { RUNS_PAGE, runTook, type JobRun } from "@/lib/jobs.client.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";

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

/** The newest runs of one job, RUNS_PAGE at a time, with Show more for the older ones. */
export function JobRuns({ id, tick }: { id: string; tick: number }) {
  const pages = useRunPages(id, RUNS_PAGE, tick);
  return (
    <div className="flex flex-col gap-3">
      <DataTable label="Runs" rows={pages.rows} columns={runColumns} rowKey={(r) => `${r.id}`} loading={pages.loading && !pages.rows}
        error={pages.error ? new Error(couldnt("load the runs", pages.error.message)) : undefined} empty={NO_RUNS} />
      <ShowMore pages={pages} />
    </div>
  );
}
