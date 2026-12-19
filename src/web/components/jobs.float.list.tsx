import { Pause, Play } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtNext, jobSubject, kindLabel, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";

interface ListProps {
  jobs: readonly JobView[];
  lastRun: (id: string) => JobRun | undefined;
  now: number;
  busy: string | null;
  onAct: (a: "pause" | "resume", j: JobView) => void;
}

const RUN_TEXT: Record<JobRun["status"], string> = { running: "Running now", ok: "Last run OK", failed: "Last run failed", timeout: "Last run timed out", skipped: "Last run skipped" };
const RUN_TONE: Record<JobRun["status"], "info" | "success" | "danger" | "neutral"> = { running: "info", ok: "success", failed: "danger", timeout: "danger", skipped: "neutral" };

function Row({ j, run, now, busy, onAct }: Omit<ListProps, "jobs" | "lastRun"> & { j: JobView; run: JobRun | undefined }) {
  const s = statusOf(j);
  const active = j.status === "active";
  return (
    <li data-job={j.id} className="flex items-start gap-2 rounded-lg px-2 py-2 hover:bg-surface-hover">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <a href={hashHref(`/jobs/${j.id}`)} className="truncate text-sm font-medium hover:underline" title={j.brief}>{jobSubject(j)} · {kindLabel(j)}</a>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <ToneBadge tone={s.tone}>{s.text}</ToneBadge>
          {run && <ToneBadge tone={RUN_TONE[run.status]}>{RUN_TEXT[run.status]}</ToneBadge>}
          <span>Next: <time dateTime={j.nextDueAt} className="tabular-nums">{active ? fmtNext(j.nextDueAt, now) : "—"}</time></span>
        </div>
        {j.lastResult && <p className="truncate text-xs text-muted-foreground" title={j.lastResult}>{j.lastResult}</p>}
      </div>
      {active
        ? <Button size="icon-sm" variant="ghost" aria-label={`Pause job ${j.id}`} title="Pause" disabled={busy === j.id} className="max-sm:size-11" onClick={() => onAct("pause", j)}><Pause aria-hidden /></Button>
        : <Button size="icon-sm" variant="ghost" aria-label={`Resume job ${j.id}`} title="Resume" disabled={busy === j.id} className="max-sm:size-11" onClick={() => onAct("resume", j)}><Play aria-hidden /></Button>}
    </li>
  );
}

/** Active and paused jobs with next run, last result and status; Pause or Resume on each. */
export function JobsFloatList({ jobs, lastRun, now, busy, onAct }: ListProps) {
  if (!jobs.length) return <p className="px-1 text-sm text-muted-foreground">No active or paused jobs.</p>;
  return <ul aria-label="Jobs" className="flex flex-col">{jobs.map((j) => <Row key={j.id} j={j} run={lastRun(j.id)} now={now} busy={busy} onAct={onAct} />)}</ul>;
}
