import { Ellipsis } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { type Column } from "@/components/data.table.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtNext, jobSubject, kindLabel, spendText, statusOf, type JobView } from "@/lib/jobs.client.ts";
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
        {canWrite && j.status !== "done" && j.type !== "telegram" && item("edit", "Edit")}
        {canWrite && j.status === "active" && item("run", "Run now")}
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
    { id: "job", header: "Job", primary: true, fill: true, hideable: false, cell: (j) => (
      <span className={cn("flex min-w-0 items-center gap-2 rounded-md", j.id === highlight && "-m-1 bg-tone-success-bg p-1 ring-2 ring-tone-success-border")}>
        <AgentAvatar role={j.agent || j.type} size={28} decorative />
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5 truncate font-medium">{jobSubject(j)}{j.id === highlight && <ToneBadge tone="success">New</ToneBadge>}</span>
          <span className="truncate text-xs text-muted-foreground" title={j.brief}>{kindLabel(j)}</span>
        </span>
      </span>
    ) },
    { id: "project", header: "Project", hideBelow: "sm", cell: (j) => <span title={j.project} className="block max-w-40 truncate">{fmtProject(j.project)}</span> },
    { id: "next", header: "Next run", hideBelow: "sm", width: "w-24", cell: (j) => <Next j={j} /> },
    { id: "last", header: "Last result", hideBelow: "lg", cell: (j) => <span title={j.lastResult} className="block max-w-56 truncate">{j.lastResult ?? "—"}</span> },
    { id: "spend", header: "Spend today", align: "right", hideBelow: "md", cell: (j) => <span className="whitespace-nowrap tabular-nums">{spendText(j)}</span> },
    { id: "status", header: "Status", cell: (j) => <JobStatus j={j} canWrite={canWrite} onAct={onAct} /> },
    { id: "actions", header: <span className="sr-only">Actions</span>, align: "right", width: "w-14", hideable: false, cell: (j) => <JobRowMenu j={j} canWrite={canWrite} onAct={onAct} /> },
  ];
}
