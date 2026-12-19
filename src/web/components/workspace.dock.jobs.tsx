import type { ComponentProps } from "react";
import { CircleAlert, Clock, Loader } from "lucide-react";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobSubject, kindLabel, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { dueChip } from "@/lib/reminders.view.ts";
import { BADGE_POLL_MS } from "@/lib/workspace.floats.ts";
import { useJobsWithRuns, type JobsData } from "@/lib/workspace.floats.use.ts";

/** Jobs the widget lists; the rest are one link away. */
export const JOBS_SHOWN = 5;
const FAILED: ReadonlySet<JobRun["status"]> = new Set(["failed", "timeout"]);
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const running = (r: JobRun | undefined) => r?.status === "running";
const failed = (r: JobRun | undefined) => !!r && FAILED.has(r.status);

/** The header: "2 scheduled · 1 running · 1 failed" (scheduled = active jobs); a part with nothing in it is left out. */
export function jobsMeta(jobs: readonly JobView[], lastRun: (id: string) => JobRun | undefined): string {
  const active = jobs.filter((j) => j.status === "active").length;
  const run = jobs.filter((j) => running(lastRun(j.id))).length;
  const bad = jobs.filter((j) => failed(lastRun(j.id))).length;
  return [active ? `${active} scheduled` : "", run ? `${run} running` : "", bad ? `${bad} failed` : ""].filter(Boolean).join(" · ");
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

/** The job's line under its brief, in words: running, last run failed, paused, or when it runs next. */
function JobState({ j, run, now }: { j: JobView; run: JobRun | undefined; now: number }) {
  if (running(run)) return <span className={cn("inline-flex items-center gap-1", TONE_CLASSES.info.text)}><Loader aria-hidden className="size-3 shrink-0" />Running now</span>;
  if (failed(run)) return <span className={cn("inline-flex items-center gap-1", TONE_CLASSES.danger.text)}><CircleAlert aria-hidden className="size-3 shrink-0" />{run?.status === "timeout" ? "Last run timed out" : "Last run failed"}</span>;
  if (j.status !== "active") return <span className="min-w-0 break-words">{statusOf(j).text.replace(/^./, (c) => c.toUpperCase())}</span>;
  return <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"><Clock aria-hidden className="size-3 shrink-0" /><time dateTime={j.nextDueAt}>{nextText(j.nextDueAt, now)}</time></span>;
}

/** The rows: each job's brief (2 lines, full on hover), who runs it and how often, and its state; a row opens the job. */
export function JobsView({ jobs, lastRun, now }: Pick<JobsData, "jobs" | "lastRun"> & { now: number }) {
  if (!jobs.length) {
    return <p className="px-1 text-xs text-muted-foreground">No scheduled jobs. Ask a manager to run something on a schedule, or <a href={hashHref("/jobs")} className={cn("underline", FOCUS)}>add one on the Jobs page</a>.</p>;
  }
  const rows = jobsForWidget(jobs, lastRun);
  const more = rows.length - JOBS_SHOWN;
  return (
    <>
      <ul aria-label="Scheduled jobs" className="flex min-w-0 flex-col divide-y rounded-md border">
        {rows.slice(0, JOBS_SHOWN).map((j) => (
          <li key={j.id} className="min-w-0">
            <a href={hashHref(`/jobs/${j.id}`)} className={cn("flex min-h-8 w-full min-w-0 flex-col gap-0.5 px-2 py-1.5 text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS)}>
              <span className="line-clamp-2 min-w-0 font-medium break-words" title={j.brief}>{j.brief}</span>
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">{jobSubject(j)} · {kindLabel(j)}</span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground"><JobState j={j} run={lastRun(j.id)} now={now} /></span>
            </a>
          </li>
        ))}
      </ul>
      {more > 0 && <a href={hashHref("/jobs")} className="flex min-h-8 items-center px-1 text-xs text-muted-foreground underline max-sm:min-h-11">See {more} more on the Jobs page</a>}
    </>
  );
}

function JobsBody({ data }: { data: JobsData }) {
  const now = useNow();
  if (data.error && !data.jobs.length) return <p role="alert" className="text-xs break-words text-tone-danger-fg">{couldnt("load the jobs", data.error.message)}</p>;
  if (data.loading && !data.jobs.length) return <p role="status" className="px-1 text-xs text-muted-foreground">Loading jobs…</p>;
  return <div className="flex min-w-0 flex-col gap-2"><JobsView jobs={data.jobs} lastRun={data.lastRun} now={now} /></div>;
}

/** The jobs and their newest runs, read every BADGE_POLL_MS while the tab is visible (the shared clock pauses on a hidden tab). */
const useJobsWidget = () => useJobsWithRuns(useNow(BADGE_POLL_MS));

/** The Scheduled jobs widget: "What runs on a schedule?" Its header counts scheduled, running and failed jobs. */
export function JobsCard(props: Omit<ComponentProps<typeof DockCard>, "meta" | "children">) {
  const data = useJobsWidget();
  return <DockCard {...props} meta={jobsMeta(data.jobs, data.lastRun)}><JobsBody data={data} /></DockCard>;
}

/** The expanded layer: the same widget, with its own reading. */
export function JobsPanel() {
  return <JobsBody data={useJobsWidget()} />;
}
