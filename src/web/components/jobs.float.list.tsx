import { useState } from "react";
import { isRepeating } from "@/components/repeat.chip.tsx";
import { CalendarClock, ChevronDown, Pause, Play, Repeat, Save, Send, Timer, Zap } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { JobDelivery, JobHistory, JobPlace } from "@/components/job.history.tsx";
import { RunMark } from "@/components/job.runs.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_PANEL, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { fmtDuration } from "@/lib/format.ts";
import { jobStatusIcon } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { keysHint, KEYS_HINT_CLASS, useListKeys, type ListKeys } from "@/lib/list.keys.ts";
import { exampleJobs,type JobForm } from "@/lib/job.form.model.ts";
import { draftOf, draftText, jobTitle, kindLabel, lastRunText, runNowBusy, runNowLabel, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";

export type FloatAction = "pause" | "resume" | "run" | "save";
/** Opens the New job form filled in (an example), or empty. */
export type StartJob = (initial: Partial<JobForm>) => void;

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const SAY = words(
  {
    under: "under 1m", dueNow: "due now", in: (span: string) => `in ${span}`, live: "Live:", repeating: "Repeating reminder", next: "Next:",
    pauseJob: (id: string) => `Pause job ${id}`, pause: "Pause", resumeJob: (id: string) => `Resume job ${id}`, resume: "Resume", history: "History",
    runJob: (verb: string, id: string) => `${verb}: job ${id}`, noJobs: "No jobs yet", what: "A job runs an agent on a schedule or in a loop, on its own, within limits you set.",
    newJob: "New job", loading: "Loading jobs", load: "load the jobs", retry: "Retry", open: "open", runNow: "run now",
    workingNow: (span: string) => `Working now · ${span}`, openPage: "Open Schedule", list: "Schedule", save: "Save",
  },
  {
    under: "kurang dari 1 mnt", dueNow: "sekarang waktunya", in: (span) => `${span} lagi`, live: "Langsung:", repeating: "Pengingat berulang", next: "Berikutnya:",
    pauseJob: (id) => `Jeda jadwal ${id}`, pause: "Jeda", resumeJob: (id) => `Lanjutkan jadwal ${id}`, resume: "Lanjutkan", history: "Riwayat",
    runJob: (verb, id) => `${verb}: jadwal ${id}`, noJobs: "Belum ada jadwal", what: "Jadwal menjalankan agent pada waktu tertentu atau berulang, sendiri, dalam batas yang Anda tetapkan.",
    newJob: "Jadwal baru", loading: "Memuat jadwal", load: "memuat jadwal", retry: "Coba lagi", open: "buka", runNow: "jalankan sekarang",
    workingNow: (span) => `Sedang berjalan · ${span}`, openPage: "Buka Schedule", list: "Schedule", save: "Simpan",
  },
);

/** A span in plain units: "under 1m", "45m", "1h 20m", "2d 3h". */
export function spanText(ms: number): string {
  if (ms < MIN) return SAY().under;
  if (ms < HOUR) return fmtDuration(ms);
  const [big, small] = ms < DAY ? [HOUR, MIN] as const : [DAY, HOUR] as const;
  const rest = Math.floor((ms % big) / small) * small;
  return rest ? `${fmtDuration(ms)} ${fmtDuration(rest)}` : fmtDuration(ms);
}

/** Countdown to the next run: "in 1h 20m"; "due now" once the time has come; "—" with none. */
export function countdown(iso: string | undefined, now: number): string {
  if (!iso) return "—";
  const ahead = Date.parse(iso) - now;
  return ahead <= 0 ? SAY().dueNow : SAY().in(spanText(ahead));
}

/** How long a running run has been going: "Working now · 3m". */
export const runningFor = (r: JobRun, now: number): string => SAY().workingNow(spanText(Math.max(0, now - Date.parse(r.startedAt))));

interface ListProps {
  jobs: readonly JobView[];
  lastRun: (id: string) => JobRun | undefined;
  now: number;
  busy: string | null;
  /** Bumped after each action, so an open history reads again. */
  version?: number;
  onAct: (a: FloatAction, j: JobView) => void;
  /** With write access: the empty state's New job button and example chips open the form. */
  onStart?: StartJob;
}

const RUN_TONE: Record<JobRun["status"], "info" | "success" | "danger" | "neutral"> = { running: "info", ok: "success", failed: "danger", timeout: "danger", skipped: "neutral" };

/** The last run at a glance: a picture and its result, or how long it has been running. A skipped run did nothing, so it keeps a plain dot. */
export function LastRun({ run, now }: { run: JobRun; now: number }) {
  const live = run.status === "running";
  return (
    <ToneBadge tone={RUN_TONE[run.status]} lead={run.status === "skipped" ? <LiveDot tone={RUN_TONE[run.status]} pulse={false} label="" /> : <RunMark status={run.status} />}>
      {live && <span className="sr-only">{SAY().live}</span>}
      <span className="tabular-nums">{live ? runningFor(run, now) : lastRunText(run, now)}</span>
    </ToneBadge>
  );
}

function Row({ j, run, now, busy, version, onAct, rowProps }: Omit<ListProps, "jobs" | "lastRun" | "onStart"> & { j: JobView; run: JobRun | undefined; rowProps: ListKeys["rowProps"] }) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false); // the last action on this row was Run now / Send now
  const sending = busy === j.id && asked;
  const act = (a: FloatAction) => {
    setAsked(a === "run");
    if (a === "run") setOpen(true); // the new run shows in the history right after
    onAct(a, j);
  };
  const s = statusOf(j);
  const active = j.status === "active";
  const RunIcon = j.type === "telegram" ? Send : Zap;
  const t = SAY();
  const ask = j.type === "ask";
  const draft = draftOf(j);
  const ref = ask ? jobTitle(j) : j.id; // an ask job is called by its name, never by "job j12"
  const Kind = ask ? CalendarClock : Timer;
  return (
    <li data-job={j.id} {...rowProps(j.id)} className="focus-ring flex min-w-0 flex-col gap-1 rounded-lg px-2 py-2 hover:bg-surface-hover">
      <div className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <a href={hashHref(`/jobs/${j.id}`)} className="flex min-w-0 items-center gap-1.5 text-sm font-medium hover:underline max-sm:min-h-touch" title={j.brief}><Kind aria-hidden className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 truncate">{jobTitle(j)} · {kindLabel(j)}</span></a>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <ToneBadge tone={s.tone} icon={s.icon ?? jobStatusIcon(j)}>{s.text}</ToneBadge>
            {ask && <><JobPlace project={j.project} /><JobDelivery deliver={j.deliver} /></>}
            {isRepeating(j.brief) && <span className="inline-flex items-center gap-1"><Repeat aria-hidden className="size-3.5 shrink-0" />{t.repeating}</span>}
            {run && <LastRun run={run} now={now} />}
            {!draft && <span>{t.next} <time dateTime={j.nextDueAt} className="tabular-nums">{active ? countdown(j.nextDueAt, now) : "—"}</time></span>}
          </div>
          {draft && <p className="text-xs text-muted-foreground">{draftText(draft)}</p>}
          {j.lastResult && <p className="truncate text-xs text-muted-foreground" title={j.lastResult}>{j.lastResult}</p>}
        </div>
        {active
          ? <Button size="icon-sm" variant="ghost" aria-label={t.pauseJob(ref)} title={t.pause} disabled={busy === j.id} className="max-sm:size-11" onClick={() => act("pause")}><Pause aria-hidden /></Button>
          : !draft && <Button size="icon-sm" variant="ghost" aria-label={t.resumeJob(ref)} title={t.resume} disabled={busy === j.id} className="max-sm:size-11" onClick={() => act("resume")}><Play aria-hidden /></Button>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="xs" variant="ghost" aria-expanded={open} aria-controls={`job-history-${j.id}`} className="max-sm:min-h-11" onClick={() => setOpen((o) => !o)}>
          <ChevronDown aria-hidden className={cn("motion-safe:transition-transform", open && "rotate-180")} />{t.history}
        </Button>
        {draft && !draft.saved && <Button size="xs" disabled={busy === j.id} className="max-sm:min-h-11" onClick={() => act("save")}><Save aria-hidden />{t.save}</Button>}
        {active && <Button size="xs" variant="outline" aria-label={t.runJob(runNowLabel(j), ref)} disabled={busy === j.id || run?.status === "running"} aria-busy={sending} className="max-sm:min-h-11" onClick={() => act("run")}>
          <RunIcon aria-hidden />{sending ? runNowBusy(j) : runNowLabel(j)}
        </Button>}
      </div>
      {open && <div id={`job-history-${j.id}`}><JobHistory j={j} version={version} /></div>}
    </li>
  );
}

/** No jobs yet: what a job is, New job, and the example jobs as one-click chips that open the form filled in. */
export function JobsEmptyState({ onStart }: { onStart?: StartJob }) {
  const t = SAY();
  return (
    <EmptyState size="compact" icon={Timer} title={t.noJobs}
      line={t.what}
      action={onStart ? { label: t.newJob, onClick: () => onStart({}) } : { label: SAY().openPage, href: hashHref("/jobs") }}
      examples={onStart ? exampleJobs().map((x) =>({ label: x.title, onClick: () => onStart(x.form) })) : undefined} />
  );
}

/** Grey rows while the jobs load. */
export const JobsLoading = ({ rows = 4 }: { rows?: number }) => <Skeleton label={SAY().loading} rows={rows} className="px-1" />;

/** The jobs could not be read: why, and Retry. */
export function JobsLoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 px-1 text-sm text-tone-danger-fg">
      <span className="min-w-0 break-words">{COULDNT()(SAY().load, message)}</span>
      <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={retry}>{SAY().retry}</Button>
    </div>
  );
}

/** Active and paused jobs with next run, last run and status, capped at SHOW_MORE_PANEL with Show more; Pause or Resume, Run now (Send now) and the run history on each. */
export function JobsFloatList({ jobs, lastRun, now, busy, version = 0, onAct, onStart }: ListProps) {
  const { visible, left, more } = useShowMore(jobs, { initial: SHOW_MORE_PANEL });
  const { listProps, rowProps } = useListKeys({
    enter: (id) => { location.hash = hashHref(`/jobs/${id}`); },
    keys: { r: (id) => {
      const j = visible.find((x) => x.id === id);
      if (j && j.status === "active" && busy !== j.id && lastRun(j.id)?.status !== "running") onAct("run", j);
    } },
  });
  if (!jobs.length) return <JobsEmptyState onStart={onStart} />;
  return (
    <div {...listProps}>
      <ul aria-label={SAY().list} className="flex min-w-0 flex-col">{visible.map((j) => <Row key={j.id} j={j} run={lastRun(j.id)} now={now} busy={busy} version={version} onAct={onAct} rowProps={rowProps} />)}</ul>
      <ShowMore left={left} onMore={more} />
      <p className={KEYS_HINT_CLASS}>{keysHint(["Enter", SAY().open], ["R", SAY().runNow])}</p>
    </div>
  );
}
