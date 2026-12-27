import { useState } from "react";
import { CalendarClock, ChevronDown, Ellipsis, Sparkles, WifiOff } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { type Column } from "@/components/data.table.tsx";
import { JobDelivery, JobHistory, JobPlace } from "@/components/job.history.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { useHostState } from "@/components/workspace.host.bar.tsx";
import { Strip, useStartHost } from "@/components/workspace.states.tsx";
import { cn } from "@/lib/cn.ts";
import { isStartCap } from "@/lib/host.words.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobButton, jobPageButton, jobSentence, type JobSentence } from "@/lib/job.sentence.ts";
import { draftOf, jobTitle, kindLabel, RUNS_PAGE, runNowLabel, spendText, statusOf, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { isEndless } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    actions: "Job actions", more: (name: string) => `More actions for ${name}`, details: "Runs and details", edit: "Edit", pause: "Pause", resume: "Resume", extend: "Extend 7 days", del: "Delete",
    open: "Open", fresh: "New", changed: "Changed", toggle: (open: boolean, name: string) => `${open ? "Hide" : "Show"} the runs of ${name}`, history: "History",
    job: "Job", today: (spend: string) => `Spent today ${spend}`, actionsColumn: "Actions", named: (label: string, name: string) => `${label}: ${name}`,
    save: "Save", telegram: "Link Telegram", signin: "Sign in", again: "Try again",
    off: "Schedules do not run while the background service is off.", start: "Start", starting: "Starting…", startFailed: "It could not be started. Wait a minute, then try again.",
  },
  {
    actions: "Tindakan tugas terjadwal", more: (name) => `Tindakan lain untuk ${name}`, details: "Kali jalan dan rincian", edit: "Ubah", pause: "Jeda", resume: "Lanjutkan", extend: "Perpanjang 7 hari", del: "Hapus",
    open: "Buka", fresh: "Baru", changed: "Diubah", toggle: (open, name) => `${open ? "Sembunyikan" : "Tampilkan"} kali jalan ${name}`, history: "Riwayat",
    job: "Tugas terjadwal", today: (spend) => `Biaya hari ini ${spend}`, actionsColumn: "Tindakan", named: (label, name) => `${label}: ${name}`,
    save: "Simpan", telegram: "Hubungkan Telegram", signin: "Masuk", again: "Coba lagi",
    off: "Jadwal tidak jalan selama layanan latar mati.", start: "Mulai", starting: "Memulai…", startFailed: "Tidak bisa dijalankan. Tunggu sebentar, lalu coba lagi.",
  },
);

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

/** `signin` opens the app's sign-in window; the page that lists the job shows it. */
export type JobAction = "edit" | "run" | "save" | "pause" | "resume" | "extend" | "delete" | "signin";
type OnAct = (a: JobAction, j: JobView) => void;
/** A job that can still be paused, resumed or extended (not done or deleted). */
const open = (j: JobView) => j.status === "active" || j.status === "paused" || j.status === "expired";

/** The "More actions" menu of one job; a reader (read-only dashboard) gets only the link to the detail page, which that page itself leaves out (`onPage`). */
function JobRowMenu({ j, canWrite, onAct, onPage }: { j: JobView; canWrite: boolean; onAct: OnAct; onPage?: boolean }) {
  const draft = draftOf(j);
  const item = (a: JobAction, label: string, danger?: boolean) => (
    <button key={a} type="button" role="menuitem" className={cn(ITEM, danger && "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => onAct(a, j))}>{label}</button>
  );
  const say = SAY();
  return (
    <Popover label={say.actions} align="end"
      trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={say.more(jobTitle(j))} className="max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>}>
      <div role="menu" className="flex w-48 flex-col py-1">
        {!onPage && <a role="menuitem" href={hashHref(`/jobs/${j.id}`)} className={ITEM}>{say.details}</a>}
        {canWrite && j.status !== "done" && item("edit", say.edit)}
        {canWrite && j.status === "active" && item("run", runNowLabel(j))}
        {canWrite && j.status === "active" && item("pause", say.pause)}
        {canWrite && j.status === "paused" && !draft && item("resume", say.resume)}
        {canWrite && open(j) && !isEndless(j) && item("extend", say.extend)}
        {canWrite && item("delete", say.del, true)}
      </div>
    </Popover>
  );
}

const LEVEL_TEXT: Record<JobSentence["level"], string> = { good: "", warn: TONE_CLASSES.warning.text, bad: TONE_CLASSES.danger.text };

/** The background service is known to be off; false while that is still being asked. */
export function useServiceOff(): boolean {
  const host = useHostState();
  return host === "down" || host === "stopped";
}

/** On top of the jobs pages while the service is off; `onStarted` reads the page again. */
export function ServiceOffStrip({ canStart, onStarted }: { canStart: boolean; onStarted: () => void }) {
  const off = useServiceOff();
  const { busy, failure, start } = useStartHost(() => { refreshInbox(); onStarted(); });
  if (!off) return null;
  const t = SAY();
  return (
    <Strip tone="warning" icon={WifiOff} action={canStart ? <Button size="sm" busy={busy && "run"} disabled={busy} onClick={() => void start()} className="max-sm:min-h-11">{busy ? t.starting : t.start}</Button> : undefined}>
      {t.off}
      {failure && <span role="alert" className="block text-tone-danger-fg">{isStartCap(failure) ? t.startFailed : failure}</span>}
    </Strip>
  );
}

/** The job's state in one sentence, coloured when it needs a look. The newest result stays on hover. */
export function JobLine({ j }: { j: JobView }) {
  const s = jobSentence(j, useNow(), useServiceOff());
  return <span title={j.lastResult ?? s.text} className={cn("line-clamp-3 text-sm [overflow-wrap:anywhere]", LEVEL_TEXT[s.level])}>{s.text}</span>;
}

/** An agent job's face; an ask job has no agent: a calendar tile, or Central's face when it works with the app's own data. */
export function JobFace({ j, size }: { j: Pick<JobView, "type" | "agent" | "project" | "needs">; size: number }) {
  if (j.type !== "ask") return <AgentAvatar role={j.agent || j.type} size={size} decorative />;
  if (j.needs?.includes("app") || (!j.project && j.needs?.includes("project"))) return <AgentAvatar role="main" manager size={size} decorative />;
  return (
    <span data-ask-face style={{ width: size, height: size }} className="inline-flex shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-muted-foreground">
      <CalendarClock aria-hidden className="size-3/5" />
    </span>
  );
}

interface RowProps { j: JobView; canWrite: boolean; onAct: OnAct; busy?: boolean }

/** The one labelled button of a job and the ⋯ menu, always on one line. `onPage`: on the job's own page, where the button is filled and never "Open". */
export function JobActions({ j, canWrite, onAct, busy, onPage }: RowProps & { onPage?: boolean }) {
  const t = SAY();
  const kind = onPage ? jobPageButton(j, canWrite) : jobButton(j, canWrite);
  const name = jobTitle(j);
  const link = kind === "open" ? hashHref(`/jobs/${j.id}`) : kind === "telegram" ? settingsHref("notifications", { focus: "telegram" }) : null;
  const label = kind === "run" ? runNowLabel(j) : kind ? t[kind] : "";
  const variant = onPage || kind === "save" ? "default" : "outline";
  return (
    <span className="flex items-center justify-end gap-1">
      {link
        ? <a href={link} aria-label={t.named(label, name)} className={cn(buttonVariants({ size: "sm", variant }), "max-sm:min-h-11")}>{label}</a>
        : kind && <Button size="sm" variant={variant} aria-label={t.named(label, name)} disabled={busy} className="max-sm:min-h-11" onClick={() => onAct(kind === "again" ? "run" : kind as JobAction, j)}>
          {label}
        </Button>}
      <JobRowMenu j={j} canWrite={canWrite} onAct={onAct} onPage={onPage} />
    </span>
  );
}

/** The job just saved. `on` ends after a while; the mark then keeps its place unseen, so no row moves. */
export interface JobMark { id: string; how: "new" | "changed"; on: boolean }
/** The table row of the job just saved: green all over, without changing its size. */
export const jobRowClass = (mark: JobMark | null) => (j: JobView): string | undefined =>
  mark?.on && mark.id === j.id ? "bg-tone-success-bg hover:bg-tone-success-bg outline-2 -outline-offset-2 outline-tone-success-border outline-solid" : undefined;

/** One job: face and name, its sentence, project and spend, and its runs behind History. Below sm the actions sit here. */
function JobCell({ j, mark, canWrite, onAct, busy }: RowProps & { mark?: JobMark | null }) {
  const [shown, setShown] = useState(false);
  const t = SAY();
  const name = jobTitle(j);
  const status = draftOf(j) ? statusOf(j) : null;
  return (
    // The shared table rules its rows; a list of jobs is told apart by space and the row's hover.
    <span className="flex min-w-0 flex-col items-start gap-1 py-2 whitespace-normal [tr:has(&)]:border-b-0">
      <span className="flex min-w-0 items-center gap-2">
        <JobFace j={j} size={28} />
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <a href={hashHref(`/jobs/${j.id}`)} className="min-w-0 rounded-sm font-medium outline-hidden [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:relative max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3">{name}</a>
            {status && <ToneBadge tone={status.tone} icon={status.icon!}>{status.text}</ToneBadge>}
            {j.id === mark?.id && <span data-mark className={cn("inline-flex", !mark.on && "invisible")}><ToneBadge tone="success" icon={Sparkles}>{mark.how === "new" ? t.fresh : t.changed}</ToneBadge></span>}
          </span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]" title={j.brief}>{kindLabel(j)}</span>
        </span>
      </span>
      {/* Indented by the face and its gap, so these line up under the name. */}
      <span data-under-name className="flex min-w-0 flex-col items-start gap-1 pl-9">
        <JobLine j={j} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <JobPlace project={j.project} />
          {j.type === "ask" && <JobDelivery deliver={j.deliver} />}
          <span>{t.today(spendText(j))}</span>
          {(j.lastRun || j.runs > 0) && (
            <Button size="xs" variant="ghost" aria-expanded={shown} aria-label={t.toggle(shown, name)} className="max-sm:min-h-11" onClick={() => setShown((o) => !o)}>
              <ChevronDown aria-hidden className={cn("transition-transform motion-reduce:transition-none", shown && "rotate-180")} />{t.history}
            </Button>
          )}
        </span>
        <span className="sm:hidden"><JobActions j={j} canWrite={canWrite} onAct={onAct} busy={busy} /></span>
      </span>
      {shown && <JobHistory j={j} pageSize={RUNS_PAGE} version={j.runs} />}
    </span>
  );
}

/** Columns of the jobs list; `onAct` and `canWrite` feed the row's button and menu; `mark` names the job just saved (its row: `jobRowClass`). */
export function jobColumns(canWrite: boolean, onAct: OnAct, mark?: JobMark | null, busy?: boolean): Column<JobView>[] {
  const t = SAY();
  return [
    { id: "job", header: t.job, primary: true, fill: true, hideable: false, width: "min-w-44", cell: (j) => <JobCell j={j} mark={mark} canWrite={canWrite} onAct={onAct} busy={busy} /> },
    { id: "actions", header: <span className="sr-only">{t.actionsColumn}</span>, align: "right", width: "whitespace-nowrap", hideBelow: "sm", hideable: false, cell: (j) => <JobActions j={j} canWrite={canWrite} onAct={onAct} busy={busy} /> },
  ];
}
