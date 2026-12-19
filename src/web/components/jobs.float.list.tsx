import { useState } from "react";
import { ChevronDown, Pause, Play, Send, Zap } from "lucide-react";
import { JobHistory } from "@/components/job.history.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtNext, jobSubject, kindLabel, lastRunText, runNowLabel, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";

export type FloatAction = "pause" | "resume" | "run";

interface ListProps {
  jobs: readonly JobView[];
  lastRun: (id: string) => JobRun | undefined;
  now: number;
  busy: string | null;
  onAct: (a: FloatAction, j: JobView) => void;
}

const RUN_TONE: Record<JobRun["status"], "info" | "success" | "danger" | "neutral"> = { running: "info", ok: "success", failed: "danger", timeout: "danger", skipped: "neutral" };

function Row({ j, run, now, busy, onAct }: Omit<ListProps, "jobs" | "lastRun"> & { j: JobView; run: JobRun | undefined }) {
  const [open, setOpen] = useState(false);
  const s = statusOf(j);
  const active = j.status === "active";
  const RunIcon = j.type === "telegram" ? Send : Zap;
  return (
    <li data-job={j.id} className="flex min-w-0 flex-col gap-1 rounded-lg px-2 py-2 hover:bg-surface-hover">
      <div className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <a href={hashHref(`/jobs/${j.id}`)} className="truncate text-sm font-medium hover:underline" title={j.brief}>{jobSubject(j)} · {kindLabel(j)}</a>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <ToneBadge tone={s.tone}>{s.text}</ToneBadge>
            {run && <ToneBadge tone={RUN_TONE[run.status]}>{lastRunText(run, now)}</ToneBadge>}
            <span>Next: <time dateTime={j.nextDueAt} className="tabular-nums">{active ? fmtNext(j.nextDueAt, now) : "—"}</time></span>
          </div>
          {j.lastResult && <p className="truncate text-xs text-muted-foreground" title={j.lastResult}>{j.lastResult}</p>}
        </div>
        {active
          ? <Button size="icon-sm" variant="ghost" aria-label={`Pause job ${j.id}`} title="Pause" disabled={busy === j.id} className="max-sm:size-11" onClick={() => onAct("pause", j)}><Pause aria-hidden /></Button>
          : <Button size="icon-sm" variant="ghost" aria-label={`Resume job ${j.id}`} title="Resume" disabled={busy === j.id} className="max-sm:size-11" onClick={() => onAct("resume", j)}><Play aria-hidden /></Button>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="xs" variant="ghost" aria-expanded={open} aria-controls={`job-history-${j.id}`} onClick={() => setOpen((o) => !o)}>
          <ChevronDown aria-hidden className={cn("transition-transform", open && "rotate-180")} />History
        </Button>
        {active && <Button size="xs" variant="outline" aria-label={`${runNowLabel(j)}: job ${j.id}`} disabled={busy === j.id || run?.status === "running"} onClick={() => onAct("run", j)}>
          <RunIcon aria-hidden />{runNowLabel(j)}
        </Button>}
      </div>
      {open && <div id={`job-history-${j.id}`}><JobHistory j={j} /></div>}
    </li>
  );
}

/** Active and paused jobs with next run, last run and status; Pause or Resume, Run now (Send now) and the run history on each. */
export function JobsFloatList({ jobs, lastRun, now, busy, onAct }: ListProps) {
  if (!jobs.length) return <p className="px-1 text-sm text-muted-foreground">No active or paused jobs.</p>;
  return <ul aria-label="Jobs" className="flex flex-col">{jobs.map((j) => <Row key={j.id} j={j} run={lastRun(j.id)} now={now} busy={busy} onAct={onAct} />)}</ul>;
}
