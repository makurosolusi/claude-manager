import { CircleAlert, CircleCheck, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { DataTable, type Column } from "@/components/data.table.tsx";
import { RunResult, ShowMore, useRunPages } from "@/components/job.history.tsx";
import type { JobRunRow } from "../../server/jobs.types.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { RUNS_PAGE, runTook, type JobRun } from "@/lib/jobs.client.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "No runs yet. The first one starts when the job is due.",
    result: { running: "Running", ok: "OK", failed: "Failed", timeout: "Timed out", skipped: "Skipped" } satisfies Record<JobRun["status"], string>,
    run: "Run", resultColumn: "Result", started: "Started", took: "Took", cost: "Cost", summary: "Summary", session: "Session", open: "Open", runs: "Runs", couldnt: (why: string) => couldnt("load the runs", why),
  },
  {
    none: "Belum pernah jalan. Yang pertama mulai saat waktunya tiba.",
    result: { running: "Berjalan", ok: "Berhasil", failed: "Gagal", timeout: "Kehabisan waktu", skipped: "Dilewati" },
    run: "Kali jalan", resultColumn: "Hasil", started: "Mulai", took: "Lama", cost: "Biaya", summary: "Ringkasan", session: "Sesi", open: "Buka", runs: "Riwayat jalan", couldnt: (why) => COULDNT("id")("memuat riwayat jalan", why),
  },
);

export const noRuns = (): string => SAY().none;
const TONE: Record<JobRun["status"], ToneKey> = { running: "info", ok: "success", failed: "danger", timeout: "danger", skipped: "neutral" };

const RESULT_ICON: Partial<Record<JobRun["status"], LucideIcon>> = { ok: CircleCheck, failed: CircleAlert, timeout: CircleAlert };

/** The picture beside a run's result; a running one moves, a skipped one has none. */
export function RunMark({ status }: { status: JobRun["status"] }) {
  if (status === "running") return <ActMark act="run" />;
  const Icon = RESULT_ICON[status];
  return Icon ? <Icon aria-hidden className="size-3.5 shrink-0" /> : null;
}

/** Columns of the run history: status, start, duration, cost, summary and the session link (the session may be gone after a run). */
export const runColumns: Column<JobRunRow>[] = [
  { id: "run", get header() { return SAY().run; }, primary: true, hideable: false, width: "w-20", cell: (r) => <span className="tabular-nums">#{r.n} <span className="text-xs text-muted-foreground">{r.id}</span></span> },
  { id: "status", get header() { return SAY().resultColumn; }, cell: (r) => <ToneBadge tone={TONE[r.status]} lead={<RunMark status={r.status} />}>{SAY().result[r.status]}</ToneBadge> },
  { id: "started", get header() { return SAY().started; }, hideBelow: "sm", cell: (r) => <RelativeTime iso={r.startedAt} clock /> },
  { id: "took", get header() { return SAY().took; }, align: "right", hideBelow: "sm", cell: (r) => <span className="tabular-nums">{runTook(r)}</span> },
  { id: "cost", get header() { return SAY().cost; }, align: "right", hideBelow: "md", cell: (r) => <span className="tabular-nums">{r.costUsd === undefined ? "—" : `$${r.costUsd.toFixed(2)}`}</span> },
  { id: "summary", get header() { return SAY().summary; }, fill: true, cell: (r) => (
    <span className="flex min-w-0 flex-col items-start gap-1 whitespace-normal">
      {r.text || r.sent ? <RunResult text={r.text} sent={r.sent} summary={r.summary ?? "—"} /> : <span title={r.summary} className="block break-words">{r.summary ?? "—"}</span>}
    </span>
  ) },
  { id: "session", get header() { return SAY().session; }, align: "right", hideBelow: "md", cell: (r) => (r.managerId ? <a className="underline underline-offset-2" href={`#/sessions/${encodeURIComponent(r.managerId)}`}>{SAY().open}</a> : "—") },
];

/** The newest runs of one job, RUNS_PAGE at a time, with Show more for the older ones. */
export function JobRuns({ id, tick }: { id: string; tick: number }) {
  const pages = useRunPages(id, RUNS_PAGE, tick);
  return (
    <div className="flex flex-col gap-3">
      <DataTable label={SAY().runs} rows={pages.rows} columns={runColumns} rowKey={(r) => `${r.id}`} loading={pages.loading && !pages.rows}
        error={pages.error ? new Error(SAY().couldnt(pages.error.message)) : undefined} empty={noRuns()} />
      <ShowMore pages={pages} />
    </div>
  );
}
