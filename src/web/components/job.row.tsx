import { useState } from "react";
import { ChevronDown, Ellipsis, Sparkles } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { type Column } from "@/components/data.table.tsx";
import { JobHistory } from "@/components/job.history.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobButton, jobSentence, type JobSentence } from "@/lib/job.sentence.ts";
import { jobTitle, kindLabel, RUNS_PAGE, runNowLabel, spendText, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    actions: "Job actions", more: (name: string) => `More actions for ${name}`, details: "Runs and details", edit: "Edit", pause: "Pause", resume: "Resume", extend: "Extend 7 days", del: "Delete",
    open: "Open", fresh: "New", toggle: (open: boolean, name: string) => `${open ? "Hide" : "Show"} the runs of ${name}`, history: "History",
    job: "Job", today: (spend: string) => `${spend} today`, actionsColumn: "Actions", named: (label: string, name: string) => `${label}: ${name}`,
  },
  {
    actions: "Tindakan tugas terjadwal", more: (name) => `Tindakan lain untuk ${name}`, details: "Kali jalan dan rincian", edit: "Ubah", pause: "Jeda", resume: "Lanjutkan", extend: "Perpanjang 7 hari", del: "Hapus",
    open: "Buka", fresh: "Baru", toggle: (open, name) => `${open ? "Sembunyikan" : "Tampilkan"} kali jalan ${name}`, history: "Riwayat",
    job: "Tugas terjadwal", today: (spend) => `${spend} hari ini`, actionsColumn: "Tindakan", named: (label, name) => `${label}: ${name}`,
  },
);

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

export type JobAction = "edit" | "run" | "pause" | "resume" | "extend" | "delete";
type OnAct = (a: JobAction, j: JobView) => void;
/** A job that can still be paused, resumed or extended (not done or deleted). */
const open = (j: JobView) => j.status === "active" || j.status === "paused" || j.status === "expired";

/** The "More actions" menu of one job; a reader (read-only dashboard) gets only the link to the detail page. */
export function JobRowMenu({ j, canWrite, onAct }: { j: JobView; canWrite: boolean; onAct: OnAct }) {
  const item = (a: JobAction, label: string, danger?: boolean) => (
    <button key={a} type="button" role="menuitem" className={cn(ITEM, danger && "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => onAct(a, j))}>{label}</button>
  );
  const say = SAY();
  return (
    <Popover label={say.actions} align="end"
      trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={say.more(jobTitle(j))} title={j.id} className="max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>}>
      <div role="menu" className="flex w-48 flex-col py-1">
        <a role="menuitem" href={hashHref(`/jobs/${j.id}`)} className={ITEM}>{say.details}</a>
        {canWrite && j.status !== "done" && item("edit", say.edit)}
        {canWrite && j.status === "active" && item("run", runNowLabel(j))}
        {canWrite && j.status === "active" && item("pause", say.pause)}
        {canWrite && j.status === "paused" && item("resume", say.resume)}
        {canWrite && open(j) && item("extend", say.extend)}
        {canWrite && item("delete", say.del, true)}
      </div>
    </Popover>
  );
}

const LEVEL_TEXT: Record<JobSentence["level"], string> = { good: "", warn: TONE_CLASSES.warning.text, bad: TONE_CLASSES.danger.text };

/** The job's state in one sentence, coloured when it needs a look. The newest result stays on hover. */
export function JobLine({ j }: { j: JobView }) {
  const s = jobSentence(j, useNow());
  return <span title={j.lastResult ?? s.text} className={cn("line-clamp-3 text-sm [overflow-wrap:anywhere]", LEVEL_TEXT[s.level])}>{s.text}</span>;
}

interface RowProps { j: JobView; canWrite: boolean; onAct: OnAct; busy?: boolean }

/** The one labelled button of a row, and the ⋯ menu. */
function JobActions({ j, canWrite, onAct, busy }: RowProps) {
  const t = SAY();
  const kind = jobButton(j, canWrite);
  const name = jobTitle(j);
  return (
    <span className="flex items-center justify-end gap-1">
      {kind === "open"
        ? <a href={hashHref(`/jobs/${j.id}`)} title={j.id} aria-label={t.named(t.open, name)} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "max-sm:min-h-11")}>{t.open}</a>
        : <Button size="sm" variant="outline" title={j.id} aria-label={t.named(kind === "run" ? runNowLabel(j) : t.resume, name)} disabled={busy} className="max-sm:min-h-11" onClick={() => onAct(kind, j)}>
          {kind === "run" ? runNowLabel(j) : t.resume}
        </Button>}
      <JobRowMenu j={j} canWrite={canWrite} onAct={onAct} />
    </span>
  );
}

/** One job: face and name, its sentence, project and spend, and its runs behind History. Below sm the actions sit here. */
function JobCell({ j, highlight, canWrite, onAct, busy }: RowProps & { highlight?: string | null }) {
  const [shown, setShown] = useState(false);
  const t = SAY();
  const name = jobTitle(j);
  return (
    // The shared table rules its rows; a list of jobs is told apart by space and the row's hover.
    <span className="flex min-w-0 flex-col items-start gap-1 py-2 whitespace-normal [tr:has(&)]:border-b-0">
      <span className={cn("flex min-w-0 items-center gap-2 rounded-md", j.id === highlight && "-m-1 bg-tone-success-bg p-1 ring-2 ring-tone-success-border")}>
        <AgentAvatar role={j.agent || j.type} size={28} decorative />
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <a href={hashHref(`/jobs/${j.id}`)} title={j.id} className="min-w-0 rounded-sm font-medium outline-hidden [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:relative max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3">{name}</a>
            {j.id === highlight && <ToneBadge tone="success" icon={Sparkles}>{t.fresh}</ToneBadge>}
          </span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]" title={j.brief}>{kindLabel(j)}</span>
        </span>
      </span>
      {/* Indented by the face and its gap, so these line up under the name. */}
      <span data-under-name className="flex min-w-0 flex-col items-start gap-1 pl-9">
        <JobLine j={j} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <ProjectName name={fmtProject(j.project)} title={j.project} />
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

/** Columns of the jobs list; `onAct` and `canWrite` feed the row's button and menu; `highlight` marks a just-created job. */
export function jobColumns(canWrite: boolean, onAct: OnAct, highlight?: string | null, busy?: boolean): Column<JobView>[] {
  const t = SAY();
  return [
    { id: "job", header: t.job, primary: true, fill: true, hideable: false, width: "min-w-44", cell: (j) => <JobCell j={j} highlight={highlight} canWrite={canWrite} onAct={onAct} busy={busy} /> },
    { id: "actions", header: <span className="sr-only">{t.actionsColumn}</span>, align: "right", width: "whitespace-nowrap", hideBelow: "sm", hideable: false, cell: (j) => <JobActions j={j} canWrite={canWrite} onAct={onAct} busy={busy} /> },
  ];
}
