import { useState, type ComponentProps } from "react";
import { CircleAlert, Clock } from "lucide-react";
import { JobSheet } from "@/components/job.form.tsx";
import { countdown, JobsEmptyState, JobsLoadError, JobsLoading, runningFor, type StartJob } from "@/components/jobs.float.list.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { JobForm } from "@/lib/job.form.model.ts";
import { jobSubject, kindLabel, lastRunText, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { dueChip } from "@/lib/reminders.view.ts";
import { BADGE_POLL_MS } from "@/lib/workspace.floats.ts";
import { useJobsWithRuns, type JobsData } from "@/lib/workspace.floats.use.ts";

/** Jobs the widget lists before Show more; See all opens the Jobs page. */
export const JOBS_SHOWN = SHOW_MORE_WIDGET;
const FAILED: ReadonlySet<JobRun["status"]> = new Set(["failed", "timeout"]);
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const running = (r: JobRun | undefined) => r?.status === "running";
const failed = (r: JobRun | undefined) => !!r && FAILED.has(r.status);

/** The header: "2 scheduled · 1 running · 1 failed" (scheduled = active jobs); a part with nothing in it is left out. `staleAt` (a failed read): "as of 14:20", or "not checked". */
export function jobsMeta(jobs: readonly JobView[], lastRun: (id: string) => JobRun | undefined, staleAt?: string): string {
  const active = jobs.filter((j) => j.status === "active").length;
  const run = jobs.filter((j) => running(lastRun(j.id))).length;
  const bad = jobs.filter((j) => failed(lastRun(j.id))).length;
  const stale = staleAt === undefined ? "" : staleAt ? `as of ${staleAt}` : "not checked";
  return [active ? `${active} scheduled` : "", run ? `${run} running` : "", bad ? `${bad} failed` : "", stale].filter(Boolean).join(" · ");
}

/** Widget order: running now first, then the ones whose last run failed, then the rest (active by next run, then paused). */
export function jobsForWidget(jobs: readonly JobView[], lastRun: (id: string) => JobRun | undefined): JobView[] {
  const rank = (j: JobView) => (running(lastRun(j.id)) ? 0 : failed(lastRun(j.id)) ? 1 : 2);
  return [...jobs].sort((a, b) => rank(a) - rank(b)); // stable: keeps jobsInOrder's order within a rank
}

/** "Next: Today 18:00"; a time already passed reads "Starting soon". */
export function nextText(iso: string | undefined, now: number): string {
  if (!iso) return "No next run";
  if (Date.parse(iso) <= now) return "Starting soon";
  return `Next: ${dueChip({ due: iso, status: "open" }, now).label}`;
}

/** The job's line under its brief, in words: running (live, with how long), last run failed, paused, or when it runs next with a countdown and the last result. */
function JobState({ j, run, now }: { j: JobView; run: JobRun | undefined; now: number }) {
  if (run && running(run)) return <span className={cn("inline-flex items-center gap-1.5 tabular-nums", TONE_CLASSES.info.text)}><LiveDot label="Live:" />{runningFor(run, now)}</span>;
  if (failed(run)) return <span className={cn("inline-flex items-center gap-1", TONE_CLASSES.danger.text)}><CircleAlert aria-hidden className="size-3 shrink-0" />{run?.status === "timeout" ? "Last run timed out" : "Last run failed"}</span>;
  if (j.status !== "active") return <span className="min-w-0 break-words">{statusOf(j).text.replace(/^./, (c) => c.toUpperCase())}</span>;
  return (
    <>
      <span className="inline-flex min-w-0 items-center gap-1"><Clock aria-hidden className="size-3 shrink-0" /><time dateTime={j.nextDueAt} className="tabular-nums">{nextText(j.nextDueAt, now)}</time></span>
      {j.nextDueAt && Date.parse(j.nextDueAt) > now && <span className="tabular-nums">{countdown(j.nextDueAt, now)}</span>}
      {run && <span className="inline-flex items-center gap-1"><LiveDot tone={run.status === "ok" ? "success" : "neutral"} pulse={false} label="" />{lastRunText(run, now)}</span>}
    </>
  );
}

/** The rows: each job's brief (2 lines, full on hover), who runs it and how often, and its state; a row opens the job. Capped at JOBS_SHOWN with Show more and See all. */
export function JobsView({ jobs, lastRun, now, onStart }: Pick<JobsData, "jobs" | "lastRun"> & { now: number; onStart?: StartJob }) {
  const { visible, left, more } = useShowMore(jobsForWidget(jobs, lastRun), { initial: JOBS_SHOWN });
  if (!jobs.length) return <JobsEmptyState onStart={onStart} />;
  return (
    <>
      <ul aria-label="Scheduled jobs" className="flex min-w-0 flex-col divide-y rounded-md border">
        {visible.map((j) => (
          <li key={j.id} className="min-w-0">
            <a href={hashHref(`/jobs/${j.id}`)} className={cn("flex min-h-8 w-full min-w-0 flex-col gap-0.5 px-2 py-1.5 text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
              <span className="line-clamp-2 min-w-0 font-medium break-words" title={j.brief}>{j.brief}</span>
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">{jobSubject(j)} · {kindLabel(j)}</span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground"><JobState j={j} run={lastRun(j.id)} now={now} /></span>
            </a>
          </li>
        ))}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={{ href: hashHref("/jobs"), label: "See all jobs" }} />
    </>
  );
}

function JobsBody({ data }: { data: WidgetData }) {
  const now = useNow();
  const canWrite = useWriteStatus().status === "write";
  const [sheet, setSheet] = useState<Partial<JobForm> | null>(null);
  const body = data.error && !data.jobs.length ? <JobsLoadError message={data.error.message} retry={data.reload} />
    : data.loading && !data.jobs.length ? <JobsLoading rows={3} />
    : <JobsView jobs={data.jobs} lastRun={data.lastRun} now={now} onStart={canWrite ? setSheet : undefined} />;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {data.error && data.jobs.length > 0 && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          Couldn't check the jobs. Shown as of {data.staleAt}.
          <Button size="sm" variant="outline" className="max-sm:h-11" onClick={data.reload}>Try again</Button>
        </p>
      )}
      {body}
      {sheet && <JobSheet open initial={sheet} usedProjects={data.jobs.map((j) => j.project)} onDone={() => { setSheet(null); data.reload(); }} onClose={() => setSheet(null)} />}
    </div>
  );
}

type WidgetData = JobsData & { reload: () => void };

/** The jobs and their newest runs, read every BADGE_POLL_MS while the tab is visible (the shared clock pauses on a hidden tab), and again on `reload`. */
function useJobsWidget(): WidgetData {
  const [extra, setExtra] = useState(0);
  const data = useJobsWithRuns(useNow(BADGE_POLL_MS) + extra);
  return { ...data, reload: () => setExtra((n) => n + 1) };
}

/** The Scheduled jobs widget: "What runs on a schedule?" Its header counts scheduled, running and failed jobs. */
export function JobsCard(props: Omit<ComponentProps<typeof DockCard>, "meta" | "children">) {
  const data = useJobsWidget();
  return <DockCard {...props} meta={jobsMeta(data.jobs, data.lastRun, data.staleAt)}><JobsBody data={data} /></DockCard>;
}

/** The expanded layer: the same widget, with its own reading. */
export function JobsPanel() {
  return <JobsBody data={useJobsWidget()} />;
}
