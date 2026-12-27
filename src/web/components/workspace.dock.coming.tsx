import { useCallback, useState } from "react";
import { AlarmClock, BellRing, Check, ChevronRight, CircleAlert, CircleCheck, Clock, Plus, RotateCcw, Timer, TriangleAlert } from "lucide-react";
import { ActBefore, Mark, uncheckedIcon } from "@/components/workspace.dock.marks.tsx";
import { NEXT_SESSION } from "../../reminders/reminder.types.ts";
import { countdown, runningFor } from "@/components/jobs.float.list.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { ReminderRow } from "@/components/reminders.float.list.tsx";
import { REMIND_FIELD, RemindLine, remindName, type Added } from "@/components/reminder.line.tsx";
import { SnoozeMenu, snoozeLabel } from "@/components/reminder.snooze.menu.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Toast } from "@/components/toaster.tsx";
import { TAP, TAP_ROW, TAP_SPACE } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobStatusIcon } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";
import { jobAction, jobTitle, kindLabel, lastRunText, runNowDone, runSummary, statusOf, type JobRun, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { presetDue, TOMORROW_MORNING } from "@/lib/reminder.form.model.ts";
import { useReminderActions } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, type Reminder, type ReminderList } from "@/lib/reminders.client.ts";
import { dueChip, shortWhen } from "@/lib/reminders.view.ts";
import { COULDNT, failOf } from "@/lib/workspace.dock.read.ts";
import { BADGE_POLL_MS, remindersInOrder } from "@/lib/workspace.floats.ts";
import { useJobsWithRuns, type JobsData } from "@/lib/workspace.floats.use.ts";

const SAY = words(
  {
    one: "thing due or running", many: "things due or running", due: "due", running: "running", nothing: "Nothing planned", markDone: (text: string) => `Mark done: ${text}`,
    done: "Done", snoozeOf: (text: string) => `Snooze: ${text}`, snooze: "Snooze", tookLong: "Took too long", failed: "Failed", live: "Live:", runAgainOf: (text: string) => `Run again: ${text}`,
    runAgain: "Run again", overdue: (n: number) => `${n} overdue`, moveAll: "Move all to tomorrow", comingUp: "Reminders",
    empty: "No reminders and no scheduled jobs.", start: "start the job", takeBack: "take it back", undo: "Undo", stale: "reminders and jobs",
    nextList: "Next up", reminders: "Reminders", overdueAll: (n: number) => `${n} overdue · Move all to tomorrow`, loading: "Loading…", noReminders: "No open reminders. Ask your manager to remind you, or add one.",
    openReminders: "Open Reminders", jobs: "Scheduled jobs", noJobs: "No jobs yet. A job runs an agent on a schedule, on its own.", openSchedule: "Open Schedule",
  },
  {
    one: "hal jatuh tempo atau berjalan", many: "hal jatuh tempo atau berjalan", due: "jatuh tempo", running: "berjalan", nothing: "Belum ada rencana", markDone: (text) => `Tandai selesai: ${text}`,
    done: "Selesai", snoozeOf: (text) => `Tunda: ${text}`, snooze: "Tunda", tookLong: "Terlalu lama", failed: "Gagal", live: "Langsung:", runAgainOf: (text) => `Jalankan lagi: ${text}`,
    runAgain: "Jalankan lagi", overdue: (n) => `${fmtInt(n)} terlambat`, moveAll: "Pindahkan semua ke besok", comingUp: "Reminders",
    empty: "Tidak ada pengingat atau jadwal otomatis.", start: "menjalankan jadwal", takeBack: "membatalkannya", undo: "Batalkan", stale: "pengingat dan jadwal",
    nextList: "Segera", reminders: "Reminders", overdueAll: (n) => `${fmtInt(n)} terlambat · Pindahkan semua ke besok`, loading: "Memuat…", noReminders: "Tidak ada pengingat. Minta manager mengingatkan Anda, atau tambahkan sendiri.",
    openReminders: "Buka Reminders", jobs: "Scheduled jobs", noJobs: "Belum ada jadwal otomatis. Jadwal menjalankan agent sendiri pada waktunya.", openSchedule: "Buka Schedule",
  },
);

const REMINDERS_HREF = hashHref("/reminders");
const FAILED: ReadonlySet<JobRun["status"]> = new Set(["failed", "timeout"]);

/** How many things to come the card lists. */
const UPCOMING_MAX = 5;

/** A job made from one sentence has a title of its own; the others go by their brief. */
const nameOf = (j: JobView): string => (j.type === "ask" ? jobTitle(j) : j.brief);

/** One thing with a time ahead: a reminder or a job's next run; `last` is how that job's previous run ended, `brief` its whole text for the hover. */
export interface NextThing { at: string; text: string; href: string; last?: JobRun; brief?: string }

/** What is due, what runs, what comes (soonest first) and the nearest of those. A failure raises no alarm here: "Needs you" has it, until he dismisses it there. */
export interface Coming { due: Reminder[]; running: { job: JobView; run: JobRun }[]; upcoming: NextThing[]; next: NextThing | null }

/** Sorts reminders and jobs into what needs a look now and what comes next. A running job is never also "next". */
export function comingOf(reminders: readonly Reminder[], jobs: readonly JobView[], lastRun: JobsData["lastRun"], now: number): Coming {
  const { due, upcoming } = remindersInOrder(reminders, now);
  const withRun = jobs.flatMap((job) => { const run = lastRun(job.id); return run ? [{ job, run }] : []; });
  const running = withRun.filter(({ run }) => run.status === "running");
  const ahead: NextThing[] = [
    ...upcoming.filter((r) => r.due !== NEXT_SESSION).map((r) => ({ at: r.due, text: r.text, href: REMINDERS_HREF })),
    ...jobs.filter((j) => j.status === "active" && j.nextDueAt && Date.parse(j.nextDueAt) > now && !running.some((x) => x.job.id === j.id))
      .map((j) => ({ at: j.nextDueAt!, text: nameOf(j), href: hashHref(`/jobs/${j.id}`), last: lastRun(j.id), brief: j.brief })),
  ];
  const soonest = ahead.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, UPCOMING_MAX);
  return { due, running, upcoming: soonest, next: soonest[0] ?? null };
}

/** "18:00, news summary"; another day keeps its name: "Tomorrow 09:00, news summary". */
export const nextWords = (n: NextThing, now: number): string => `${shortWhen(n.at, now)}, ${n.text}`;

export const hasComing = (c: Coming): boolean => c.due.length + c.running.length + c.upcoming.length > 0;

export const comingCount =(c: Coming) => cardCount(c.due.length + c.running.length, SAY().one, SAY().many);

/** The closed card: "2 due · 1 running", else what comes next. `unread`: the reminders or jobs were never read, so "nothing" cannot be said. */
export function comingMeta(c: Coming, now: number, unread = false, failed = false): string {
  const t = SAY();
  const parts = [c.due.length ? `${c.due.length} ${t.due}` : "", c.running.length ? `${c.running.length} ${t.running}` : ""].filter(Boolean);
  return parts.join(" · ") || (c.next ? nextWords(c.next, now) : unread ? notChecked(failed) : t.nothing);
}

const ROW = "flex min-w-0 flex-col gap-0.5 py-1.5";
const LINE = "flex min-w-0 items-center gap-1.5 text-xs";
const MARK = "size-3.5 shrink-0 text-muted-foreground";
const TITLE = cn("min-w-0 truncate rounded-sm text-sm hover:underline max-sm:inline-flex max-sm:min-h-touch max-sm:items-center", FOCUS);

/** A due reminder in two lines: what (the full text on hover, a click opens Reminders), then how late, Done and Snooze. */
export function DueRow({ r, now, busy, onDone, onSnooze }: { r: Reminder; now: number; busy: boolean; onDone: (r: Reminder) => void; onSnooze: (r: Reminder, at: string, label: string) => void }) {
  const chip = dueChip(r, now);
  const t = SAY();
  return (
    <li data-reminder={r.id} className={ROW}>
      <a href={REMINDERS_HREF} title={r.text} className={TITLE}><span className="truncate">{r.text}</span></a>
      <div className={cn(LINE, TAP_ROW)}>
        <span title={chip.exact} className={cn("min-w-0 flex-1 truncate tabular-nums", TONE_CLASSES[chip.tone].text)}><Mark icon={chip.tone === "danger" ? TriangleAlert : Clock} />{chip.label}</span>
        <Button size="xs" variant="outline" className={TAP} aria-label={t.markDone(r.text)} disabled={busy} onClick={() => onDone(r)}><Check aria-hidden />{t.done}</Button>
        <SnoozeMenu onPick={(at, label) => onSnooze(r, at, label)}
          trigger={(p) => <Button size="xs" variant="ghost" className={TAP} aria-label={t.snoozeOf(r.text)} disabled={busy} {...p}><AlarmClock aria-hidden />{t.snooze}</Button>} />
      </div>
    </li>
  );
}

/** Why the last run failed, in the run's own words. */
export const failReason = (job: JobView, run: JobRun): string => `${run.status === "timeout" ? SAY().tookLong : SAY().failed}${run.summary ? `: ${runSummary(job, run)}` : ""}`;

/** A failed job in two lines: what, then why and Run again. A running one says for how long. */
export function JobRow({ job, run, now, busy, onRun }: { job: JobView; run: JobRun; now: number; busy: boolean; /** Absent: a page that may not write. */ onRun?: (j: JobView) => void }) {
  const live = run.status === "running";
  const why = live ? runningFor(run, now) : failReason(job, run);
  const t = SAY();
  return (
    <li className={ROW}>
      <a href={hashHref(`/jobs/${job.id}`)} title={job.brief} className={TITLE}><span className="truncate">{nameOf(job)}</span></a>
      <div className={cn(LINE, !live && onRun && TAP_ROW)}>
        {live ? <><ActMark act="run" /><span className="sr-only">{t.live}</span></> : <Timer aria-hidden className={MARK} />}
        <span title={why} className={cn("min-w-0 flex-1 truncate tabular-nums", TONE_CLASSES[live ? "info" : "danger"].text)}>{why}</span>
        {!live && onRun && <Button size="xs" variant="outline" className={TAP} aria-label={t.runAgainOf(nameOf(job))} disabled={busy} onClick={() => onRun(job)}><RotateCcw aria-hidden />{t.runAgain}</Button>}
      </div>
    </li>
  );
}

/** A thing to come in two lines: what, then when with the countdown, and a job's last result. */
function UpcomingRow({ n, now }: { n: NextThing; now: number }) {
  return (
    <li className={ROW}>
      <a href={n.href} title={n.brief ?? n.text} className={TITLE}><span className="truncate">{n.text}</span></a>
      <div className={cn(LINE, "flex-wrap text-muted-foreground tabular-nums")}>
        <span><Mark icon={Timer} />{shortWhen(n.at, now)} · {countdown(n.at, now)}</span>
        {n.last && <span className="min-w-0 truncate">{n.last.status !== "running" && <Mark icon={n.last.status === "ok" ? CircleCheck : CircleAlert} />}{lastRunText(n.last, now)}</span>}
      </div>
    </li>
  );
}

/** From this many overdue on, one line stands for them. */
const OVERDUE_ROWS_MAX = 3;

/** "5 overdue · Move all to tomorrow": the count opens the rows, the button moves them all (with Undo). */
export function OverdueLine({ count, open, busy, onToggle, onMoveAll }: { count: number; open: boolean; busy: boolean; onToggle: () => void; onMoveAll: () => void }) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1 text-xs", TAP_ROW)}>
      <button type="button" aria-expanded={open} onClick={onToggle} className={cn("inline-flex min-h-7 items-center gap-1 rounded-sm hover:underline max-sm:min-h-11", TONE_CLASSES.danger.text, FOCUS)}>
        <ChevronRight aria-hidden className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-90")} />{SAY().overdue(count)}
      </button>
      <Button size="xs" variant="ghost" className={cn("ml-auto", TAP)} disabled={busy} onClick={onMoveAll}>{SAY().moveAll}</Button>
    </div>
  );
}

interface ViewProps {
  c: Coming; now: number; busy: boolean;
  onDone: (r: Reminder) => void; onSnooze: (r: Reminder, at: string, label: string) => void; onMoveAll: (rs: readonly Reminder[]) => void; onRun?: (j: JobView) => void;
  /** As in `comingMeta`. */
  unread?: boolean; failed?: boolean;
}

/** Due reminders (more than three as one line), then running jobs (5 rows a page), then the next 5 things to come. */
export function ComingView({ c, now, busy, onDone, onSnooze, onMoveAll, onRun, unread, failed }: ViewProps) {
  const [open, setOpen] = useState(false);
  const many = c.due.length > OVERDUE_ROWS_MAX;
  const rows = [...(many && !open ? [] : c.due.map((due) => ({ due }))), ...c.running];
  const { visible, pager } = usePager(rows, SHOW_MORE_WIDGET);
  const t = SAY();
  return (
    <>
      {many && <OverdueLine count={c.due.length} open={open} busy={busy} onToggle={() => setOpen(!open)} onMoveAll={() => onMoveAll(c.due)} />}
      {rows.length > 0 && (
        <ul aria-label={t.comingUp}className="-my-1.5 flex min-w-0 flex-col gap-1">
          {visible.map((v) => ("due" in v
            ? <DueRow key={v.due.id} r={v.due} now={now} busy={busy} onDone={onDone} onSnooze={onSnooze} />
            : <JobRow key={v.job.id} job={v.job} run={v.run} now={now} busy={busy} onRun={onRun} />))}
        </ul>
      )}
      <Pager {...pager} label={t.comingUp} />
      {c.upcoming.length > 0 && (
        <ul aria-label={t.nextList} className="-my-1.5 flex min-w-0 flex-col gap-1">
          {c.upcoming.map((n) => <UpcomingRow key={`${n.href} ${n.at} ${n.text}`} n={n} now={now} />)}
        </ul>
      )}
      {!hasComing(c) && <NothingNow mark={unread ? <Mark icon={uncheckedIcon(failed)} /> : undefined}>{unread ? notChecked(failed) : t.empty}</NothingNow>}
    </>
  );
}

/** Reminders and jobs, read every BADGE_POLL_MS while the tab is visible (the shared clock pauses on a hidden tab) and after each write. */
function useComing(on: boolean) {
  const [version, setVersion] = useState(0);
  const tick = useNow(BADGE_POLL_MS) + version;
  const now = useNow();
  const reload = () => setVersion((v) => v + 1);
  // Read also while the card is hidden: the headline may not call it calm while a reminder is due.
  const list = useApi<ReminderList>(REMINDERS_PATH, { status: "open" }, tick);
  const jobs = useJobsWithRuns(tick, on);
  const reminders = list.data?.items ?? [];
  const canWrite = useWriteStatus().status === "write";
  const acts = useReminderActions(reload);
  const [ran, setRan] = useState<{ text: string; bad: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  const closeRan = useCallback(() => setRan(null), []);
  const run = async (j: JobView) => {
    setStarting(true);
    try { setRan({ text: runNowDone(await jobAction("run", j.id)), bad: false }); } catch (e) { setRan({ text: COULDNT()(SAY().start, e instanceof Error ? e.message : String(e)), bad: true }); }
    setStarting(false);
    reload();
  };
  const c = comingOf(reminders, jobs.jobs, jobs.lastRun, now);
  const added: Added = (text, undo) => {
    acts.notify(text, () => void undo().then(reload, (e: unknown) => setRan({ text: COULDNT()(SAY().takeBack, e instanceof Error ? e.message : String(e)), bad: true })));
    reload();
  };
  const error = list.error ?? jobs.error;
  const times = [list.okAt, jobs.okAt].filter((t): t is number => t !== undefined);
  return {
    c, now, reload, reminders, jobs, acts,
    remindersUnread: list.okAt === undefined,
    unread: times.length < 2,
    failed: !!error,
    facts: {
      content: hasComing(c), still: c.due.length + c.running.length === 0,
      loading: on && (list.loading || jobs.loading), fail: error ? failOf(error) : null, okAt: times.length === 2 ? Math.min(...times) : null,
    },
    /** The reminders read alone, the jobs aside. */
    read: list.error ? ("failed" as const) : list.loading ? ("loading" as const) : ("ok" as const),
    busy: acts.busy || starting,
    onDone: (r: Reminder) => void acts.complete([r]), onSnooze: (r: Reminder, at: string, label: string) => void acts.snooze([r], at, label),
    onMoveAll: (rs: readonly Reminder[]) => { const at = presetDue(TOMORROW_MORNING); void acts.snooze(rs, at, snoozeLabel(at, Date.now())); },
    onRun: canWrite ? (j: JobView) => void run(j) : undefined,
    /** Absent: a page that may not write. */
    onAdded: canWrite ? added : undefined,
    toast: acts.toast ? <Toast tone="success" onClose={acts.closeToast} action={acts.toast.undo ? { label: SAY().undo,onClick: acts.toast.undo } : undefined}>{acts.toast.text}</Toast>
      : ran ? <Toast tone={ran.bad ? "danger" : "success"} onClose={closeRan}>{ran.text}</Toast> : null,
  };
}
type ComingState = ReturnType<typeof useComing>;

const Problems = ({ s }: { s: ComingState }) => (
  <>
    <StaleNote what={SAY().stale}facts={s.facts} onRetry={s.reload} />
    {s.acts.problem && <p role="alert" className="text-xs break-words text-tone-danger-fg"><Mark icon={TriangleAlert} />{s.acts.problem}</p>}
  </>
);

/** The header's "+" to "Remind me…"; none on a page that may not write. */
export const remindAction = (onAdded: Added | undefined): CardView["action"] =>
  onAdded && { label: remindName(), icon: <Plus aria-hidden className="size-3.5" />, focus: REMIND_FIELD };

/** The Reminders card: what is due or running, the next things to come, and "Remind me…". */
export function useComingCard(on: boolean): CardView & { due: number; reminders: "ok" | "loading" | "failed" } {
  const s = useComing(on);
  const count = s.facts.loading || s.facts.fail ? undefined : comingCount(s.c);
  return {
    due: s.c.due.length, reminders: s.read, facts: s.facts, count, meta: comingMeta(s.c, s.now, s.unread, s.failed), toast: s.toast,
    action: remindAction(s.onAdded),
    body: <><Problems s={s} /><ComingView c={s.c} now={s.now} busy={s.busy} onDone={s.onDone} onSnooze={s.onSnooze} onMoveAll={s.onMoveAll} onRun={s.onRun} unread={s.unread} failed={s.failed} />{s.onAdded && <RemindLine onAdded={s.onAdded} />}</>,
  };
}

const PART = "flex items-center gap-1.5 text-sm font-semibold";

/** The expanded layer: every open reminder and every job, with their pages one click away. */
export function ComingPanel() {
  const s = useComing(true);
  const { due, upcoming } = remindersInOrder(s.reminders, s.now);
  const reminders = useShowMore([...due, ...upcoming], { initial: SHOW_MORE_PANEL });
  const jobs = useShowMore(s.jobs.jobs, { initial: SHOW_MORE_PANEL });
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Problems s={s} />
      <section aria-label={t.reminders} className="flex min-w-0 flex-col gap-1">
        <h3 className={PART}><BellRing aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.reminders}</h3>
        {s.onAdded && <RemindLine onAdded={s.onAdded} />}
        {due.length > OVERDUE_ROWS_MAX && <Button size="xs" variant="ghost" className={cn("self-start", TAP, TAP_SPACE)} disabled={s.busy} onClick={() => s.onMoveAll(due)}>{t.overdueAll(due.length)}</Button>}
        {due.length + upcoming.length === 0 && <NothingNow mark={s.facts.loading ? <ActBefore act="look" /> : s.remindersUnread ? <Mark icon={uncheckedIcon(s.failed)} /> : undefined}>{s.facts.loading ? t.loading : s.remindersUnread ? notChecked(s.failed) : t.noReminders}</NothingNow>}
        <ul className="flex min-w-0 flex-col">{reminders.visible.map((r) => <ReminderRow key={r.id} r={r} now={s.now} busy={s.busy} onDone={s.onDone} onSnooze={s.onSnooze} />)}</ul>
        <ShowMore left={reminders.left} onMore={reminders.more} seeAll={{ href: REMINDERS_HREF, label: t.openReminders }} />
      </section>
      <section aria-label={t.jobs} className="flex min-w-0 flex-col gap-1">
        <h3 className={PART}><Timer aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.jobs}</h3>
        {s.jobs.jobs.length === 0 && <NothingNow mark={s.facts.loading ? <ActBefore act="look" /> : s.jobs.okAt === undefined ? <Mark icon={uncheckedIcon(s.failed)} /> : undefined}>{s.facts.loading ? t.loading : s.jobs.okAt === undefined ? notChecked(s.failed) : t.noJobs}</NothingNow>}
        <ul className="flex min-w-0 flex-col gap-1">
          {jobs.visible.map((j) => {
            const run = s.jobs.lastRun(j.id);
            if (run && (run.status === "running" || FAILED.has(run.status))) return <JobRow key={j.id} job={j} run={run} now={s.now} busy={s.busy} onRun={s.onRun} />;
            const state = statusOf(j);
            const Icon = state.icon ?? (j.status === "paused" ? jobStatusIcon(j) : Timer);
            return (
              <li key={j.id} className={ROW}>
                <a href={hashHref(`/jobs/${j.id}`)} title={j.brief} className={TITLE}><span className="truncate">{nameOf(j)}</span></a>
                <span className={cn(LINE, "text-muted-foreground tabular-nums")}><Icon aria-hidden className={MARK} /><span className="min-w-0 truncate">{kindLabel(j)} · {j.status === "active" ? countdown(j.nextDueAt, s.now) : state.text}</span></span>
              </li>
            );
          })}
        </ul>
        <ShowMore left={jobs.left} onMore={jobs.more} seeAll={{ href: hashHref("/jobs"), label: t.openSchedule }} />
      </section>
      {s.toast}
    </div>
  );
}
