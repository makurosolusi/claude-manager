import { FileText, Link2, Quote } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { kindLabel, ownerWords, parentLabel, planProgress } from "@/lib/tasks.docs.ts";
import { taskRef, type TaskHistory, type TaskListItem } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

type Item = Pick<TaskListItem, "kind" | "parentId" | "subtasks" | "subtasksDone" | "body" | "doc" | "status">;

/** The kind chip of a research, plan, step or request card; nothing for a plain task. */
export function KindChip({ t }: { t: Pick<Item, "kind"> }) {
  const label = kindLabel(t);
  return label ? <ToneBadge tone={t.kind === "request" ? "info" : "neutral"} icon={FileText}>{label}</ToneBadge> : null;
}

const SAY = words(
  { progress: "Plan progress", done: (d: number, total: number) => `${d} of ${total} steps done` },
  { progress: "Kemajuan rencana", done: (d, total) => `${fmtInt(d)} dari ${fmtInt(total)} langkah selesai` },
);

/** "3/7" with a bar: the plan's steps done of all. */
export function PlanProgress({ t }: { t: Pick<Item, "kind" | "subtasks" | "subtasksDone"> }) {
  const p = planProgress(t);
  if (!p) return null;
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <span role="progressbar" aria-label={SAY().progress} aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-valuetext={SAY().done(p.done, p.total)} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-tone-success-fg" style={{ width: `${p.pct}%` }} />
      </span>
      <span>{p.text}</span>
    </span>
  );
}

/** "Plan T-12" / "Research T-4": the link up to the card this one belongs to. `href` is absent where a link makes no sense. */
export function ParentChip({ t, href, name }: { t: Pick<Item, "kind" | "parentId">; href?: (id: number) => string; name?: string }) {
  const label = parentLabel(t);
  if (!label || t.parentId == null) return null;
  const text = `${label} ${name ?? taskRef(t.parentId)}`;
  return href ? <a href={href(t.parentId)} className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"><Link2 aria-hidden className="size-3" />{text}</a>
    : <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Link2 aria-hidden className="size-3" />{text}</span>;
}

/** The owner's own words of a request, quoted; plain text. */
export function OwnerQuote({ t, history }: { t: Pick<Item, "kind" | "body">; history?: readonly Pick<TaskHistory, "kind" | "why" | "new">[] }) {
  const quote = ownerWords(t, history);
  return quote ? <q className="flex items-start gap-1 text-xs break-words text-muted-foreground [quotes:none]"><Quote aria-hidden className="mt-0.5 size-3 shrink-0" /><span>{quote}</span></q> : null;
}
