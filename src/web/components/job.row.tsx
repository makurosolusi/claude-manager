import { useState } from "react";
import { ChevronDown, Ellipsis, Send, Zap } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { type Column } from "@/components/data.table.tsx";
import { JobHistory } from "@/components/job.history.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtNext, jobSubject, kindLabel, lastRunText, RUNS_PAGE, runNowLabel, spendText, statusOf, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

export type JobAction = "edit" | "run" | "pause" | "resume" | "extend" | "delete";
/** A job that can still be paused, resumed or extended (not done or deleted). */
const open = (j: JobView) => j.status === "active" || j.status === "paused" || j.status === "expired";

/** The "More actions" menu of one job; a reader (read-only dashboard) gets only the link to the detail page. */
export function JobRowMenu({ j, canWrite, onAct }: { j: JobView; canWrite: boolean; onAct: (a: JobAction, j: JobView) => void }) {
  const item = (a: JobAction, label: string, danger?: boolean) => (
    <button key={a} type="button" role="menuitem" className={cn(ITEM, danger && "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => onAct(a, j))}>{label}</button>
  );
  return (
    <Popover label="Job actions" align="end"
      trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`More actions for job ${j.id}`} className="max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>}>
      <div role="menu" className="flex w-48 flex-col py-1">
        <a role="menuitem" href={hashHref(`/jobs/${j.id}`)} className={ITEM}>Runs and details</a>
        {canWrite && j.status !== "done" && item("edit", "Edit")}
        {canWrite && j.status === "active" && item("run", runNowLabel(j))}
        {canWrite && j.status === "active" && item("pause", "Pause")}
        {canWrite && j.status === "paused" && item("resume", "Resume")}
        {canWrite && open(j) && item("extend", "Extend 7 days")}
        {canWrite && item("delete", "Delete", true)}
      </div>
    </Popover>
  );
}

function Next({ j }: { j: JobView }) {
  const now = useNow();
  return <time dateTime={j.nextDueAt} title={j.nextDueAt} className="whitespace-nowrap tabular-nums">{j.status === "active" ? fmtNext(j.nextDueAt, now) : "—"}</time>;
}

/** The job cell: who and when, its last run, and a History toggle that shows its newest runs right below.
 *  Below sm the row is a stacked card: the Status and actions columns hide and show here, under the name. */
function JobCell({ j, highlight, canWrite, onAct }: { j: JobView; highlight?: string | null; canWrite: boolean; onAct: (a: JobAction, j: JobView) => void }) {
  const [open, setOpen] = useState(false);
  const now = useNow();
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className={cn("flex min-w-0 items-center gap-2 rounded-md", j.id === highlight && "-m-1 bg-tone-success-bg p-1 ring-2 ring-tone-success-border")}>
        <AgentAvatar role={j.agent || j.type} size={28} decorative />
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5 truncate font-medium">{jobSubject(j)}{j.id === highlight && <ToneBadge tone="success">New</ToneBadge>}</span>
          <span className="truncate text-xs text-muted-foreground" title={j.brief}>{kindLabel(j)}</span>
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="sm:hidden"><JobStatus j={j} canWrite={canWrite} onAct={onAct} /></span>
        <span className="min-w-0 whitespace-normal break-words tabular-nums">{j.lastRun ? lastRunText(j.lastRun, now) : "No runs yet"}</span>
        <Button size="xs" variant="ghost" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the runs of job ${j.id}`} onClick={() => setOpen((o) => !o)}>
          <ChevronDown aria-hidden className={cn("transition-transform", open && "rotate-180")} />History
        </Button>
        <span className="ml-auto sm:hidden"><JobActions j={j} canWrite={canWrite} onAct={onAct} /></span>
      </span>
      {open && <JobHistory j={j} pageSize={RUNS_PAGE} version={j.runs} />}
    </span>
  );
}

/** Status chip; a manager's new job also gets a Resume button right there (a 44px target on phones). */
export function JobStatus({ j, canWrite, onAct }: { j: JobView; canWrite: boolean; onAct: (a: JobAction, j: JobView) => void }) {
  const s = statusOf(j);
  return (
    <span className="flex flex-col items-start gap-1.5">
      <ToneBadge tone={s.tone}>{s.text}</ToneBadge>
      {j.waitingForOk && canWrite && <Button size="sm" className="max-sm:min-h-11" onClick={() => onAct("resume", j)}>Resume</Button>}
    </span>
  );
}

/** Columns of the jobs table; `onAct` and `canWrite` feed the status cell and the row menu; `highlight` marks a just-created job. */
export function jobColumns(canWrite: boolean, onAct: (a: JobAction, j: JobView) => void, highlight?: string | null): Column<JobView>[] {
  return [
    { id: "job", header: "Job", primary: true, fill: true, hideable: false, width: "min-w-44", cell: (j) => <JobCell j={j} highlight={highlight} canWrite={canWrite} onAct={onAct} /> },
    { id: "project", header: "Project", hideBelow: "sm", cell: (j) => <span title={j.project} className="block max-w-40 truncate">{fmtProject(j.project)}</span> },
    { id: "next", header: "Next run", hideBelow: "sm", width: "w-24", cell: (j) => <Next j={j} /> },
    { id: "last", header: "Last result", hideBelow: "lg", cell: (j) => <span title={j.lastResult} className="block max-w-56 truncate">{j.lastResult ?? "—"}</span> },
    { id: "spend", header: "Spend today", align: "right", hideBelow: "md", cell: (j) => <span className="whitespace-nowrap tabular-nums">{spendText(j)}</span> },
    { id: "status", header: "Status", hideBelow: "sm", cell: (j) => <JobStatus j={j} canWrite={canWrite} onAct={onAct} /> },
    { id: "actions", header: <span className="sr-only">Actions</span>, align: "right", width: "w-24", hideBelow: "sm", hideable: false, cell: (j) => <JobActions j={j} canWrite={canWrite} onAct={onAct} /> },
  ];
}

/** Run now (active jobs, owner only) and the More actions menu. */
function JobActions({ j, canWrite, onAct }: { j: JobView; canWrite: boolean; onAct: (a: JobAction, j: JobView) => void }) {
  return (
    <span className="flex items-center justify-end gap-1">
      {canWrite && j.status === "active" && (
        <Button size="icon-sm" variant="ghost" aria-label={`${runNowLabel(j)}: job ${j.id}`} title={runNowLabel(j)} disabled={j.lastRun?.status === "running"} className="max-sm:size-11" onClick={() => onAct("run", j)}>
          {j.type === "telegram" ? <Send aria-hidden /> : <Zap aria-hidden />}
        </Button>
      )}
      <JobRowMenu j={j} canWrite={canWrite} onAct={onAct} />
    </span>
  );
}
