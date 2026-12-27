import { CircleAlert, GitMerge, ListTree, ShieldQuestion } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { RunLine } from "@/components/tasks.card.run.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { CUSTOM_ROLE_ICON, KPI_ICON, PRIORITY_ICON, ROLE_ICON } from "@/lib/icon.map.ts";
import { KindChip, OwnerQuote, ParentChip, PlanProgress } from "@/components/tasks.card.docs.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd } from "@/lib/format.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { cardTitle, kindLabel, planProgress } from "@/lib/tasks.docs.ts";
import { baseName } from "@/lib/palette.sources.ts";
import { mergeNotDetected, priorityLabel, PRIORITY_TONE, STATUS_LABEL, tokensText } from "@/lib/tasks.view.ts";
import { taskRef, type TaskListItem } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

/** The drag payload type: the task id as text. */
export const TASK_DRAG_TYPE = "application/x-cm-task";

const SAY = words(
  {
    tokens: (n: string) => `${n} tokens`, steps: (done: string) => `${done} steps done`, priority: (p: string) => `${p} priority`, movable: "movable task",
    unverified: "unverified", merge: "merge not detected", subtasks: (n: number) => `${n} subtask${n === 1 ? "" : "s"}`,
  },
  {
    tokens: (n) => `${n} token`, steps: (done) => `${done} langkah selesai`, priority: (p) => `prioritas ${p}`, movable: "tugas yang bisa dipindah",
    unverified: "belum diperiksa", merge: "merge belum terlihat", subtasks: (n) => `${fmtInt(n)} subtugas`,
  },
);

/** "12k tokens · ≈ $0.42";the dollars only when the usage pricing priced every run; null when there are no tokens either. */
export function usageText(t: Pick<TaskListItem, "tokens" | "costUsd">): string | null {
  if (t.tokens == null && t.costUsd == null) return null;
  const parts = [...(t.tokens == null ? [] : [SAY().tokens(tokensText(t.tokens))]), ...(t.costUsd == null ? [] : [`≈ ${fmtUsd(t.costUsd)}`])];
  return parts.join(" · ");
}

interface Props {
  t: TaskListItem;
  href: string;
  now: number;
  /** Roving focus: only the focused card (or the board's first) is in the tab order. */
  tabbable: boolean;
  /** The owner may drag it (never on a read-only dashboard). */
  draggable: boolean;
  onFocus: () => void;
  /** The all-projects page: name the task's project. */
  showProject?: boolean;
}

/** A board card: a large link to the task with its assignee, role, priority, flags and usage; draggable to move it. */
export function TaskCard({ t, href, now, tabbable, draggable, onFocus, showProject = false }: Props) {
  const project = showProject ? baseName(t.cwd) : null;
  const usage = usageText(t);
  const prog = planProgress(t);
  const title = cardTitle(t);
  const say = SAY();
  return (
    <a href={href} data-task-id={t.id} tabIndex={tabbable ? 0 : -1} draggable={draggable} onFocus={onFocus}
      onDragStart={(e) => { e.dataTransfer.setData(TASK_DRAG_TYPE, String(t.id)); e.dataTransfer.effectAllowed = "move"; }}
      aria-label={`${taskRef(t.id)} ${title},${[kindLabel(t), prog && say.steps(prog.text), STATUS_LABEL()[t.status], say.priority(priorityLabel(t.priority)), t.assigneeName, project].filter(Boolean).join(", ")}`}
      aria-roledescription={draggable ? say.movable : undefined} aria-keyshortcuts={draggable && t.status === "review" ? "a b" : undefined}
      className={cn("flex min-h-16 flex-col gap-2 rounded-lg bg-card p-3 text-sm shadow-xs outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40",
        draggable && "cursor-grab active:cursor-grabbing")}>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="shrink-0 font-mono whitespace-nowrap">{taskRef(t.id)}</span>
        {t.priority !== 2 && <ToneBadge tone={PRIORITY_TONE[t.priority]} icon={PRIORITY_ICON[t.priority]}>{priorityLabel(t.priority)}</ToneBadge>}
        <span className="ml-auto min-w-0 truncate"><RelativeTime iso={new Date(t.updatedAt).toISOString()} clock /></span>
      </span>
      <span className="font-medium break-words" title={title === t.title ? undefined : t.title}>{title}</span>
      {project && <ProjectName name={project} title={t.cwd} className="text-xs text-muted-foreground" />}
      {(t.kind || t.parentId != null) && <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><KindChip t={t} /><ParentChip t={t} /></span>}
      <OwnerQuote t={t} />
      <PlanProgress t={t} />
      {(t.assigneeName || t.assigneeRole) && (
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <AgentAvatar role={t.assigneeRole ?? t.assigneeName ?? ""} size={20} decorative />
          {t.assigneeName && <span className="truncate">{t.assigneeName}</span>}
          {t.assigneeRole && <ToneBadge className="ml-auto" icon={ROLE_ICON[t.assigneeRole] ?? CUSTOM_ROLE_ICON}>{t.assigneeRole}</ToneBadge>}
        </span>
      )}
      <RunLine t={t} now={now} />
      {(t.unverified || mergeNotDetected(t, now)) && (
        <span className="flex flex-wrap gap-1">
          {t.unverified && <ToneBadge tone="warning" icon={ShieldQuestion}>{say.unverified}</ToneBadge>}
          {mergeNotDetected(t, now) && <ToneBadge tone="warning" icon={GitMerge}>{say.merge}</ToneBadge>}
        </span>
      )}
      {t.why && <span className="flex items-start gap-1 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span className="break-words" title={t.why}>{taskWhy(t.why)}</span></span>}
      {(usage || (t.subtasks > 0 && !prog)) && (
        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground tabular-nums">
          {usage && <span className="inline-flex items-center gap-1"><KPI_ICON.cost aria-hidden className="size-3 shrink-0" />{usage}</span>}
          {t.subtasks > 0 && !prog && <span className="inline-flex items-center gap-1"><ListTree aria-hidden className="size-3 shrink-0" />{say.subtasks(t.subtasks)}</span>}
        </span>
      )}
    </a>
  );
}
