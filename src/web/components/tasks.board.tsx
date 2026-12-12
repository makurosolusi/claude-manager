import { CircleAlert, GitMerge, ShieldQuestion, User } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { BOARD_COLUMNS, DONE_SHOWN, mergeNotDetected, priorityLabel, PRIORITY_TONE, STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import { PRIORITY_LABELS, taskRef, type TaskListItem, type TaskStatus } from "../../tasks/tasks.types.ts";

/** The chips a task shows on a card and in a row: priority (when not normal), assignee, unverified, merge not detected. */
export function TaskChips({ t, now }: { t: Pick<TaskListItem, "priority" | "assigneeName" | "unverified" | "status" | "updatedAt">; now: number }) {
  return (
    <>
      {t.priority !== 2 && <ToneBadge tone={PRIORITY_TONE[t.priority]}>{priorityLabel(t.priority)}</ToneBadge>}
      {t.assigneeName && <ToneBadge icon={User}>{t.assigneeName}</ToneBadge>}
      {t.unverified && <ToneBadge tone="warning" icon={ShieldQuestion}>unverified</ToneBadge>}
      {mergeNotDetected(t, now) && <ToneBadge tone="warning" icon={GitMerge}>merge not detected</ToneBadge>}
    </>
  );
}

function Card({ t, href, now }: { t: TaskListItem; href: string; now: number }) {
  return (
    <a href={href} aria-label={`${taskRef(t.id)} ${t.title}, ${STATUS_LABEL[t.status]}, ${PRIORITY_LABELS[t.priority]} priority`}
      className="flex min-h-11 flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-sm shadow-xs outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40">
      <span className="flex items-center gap-2 text-xs text-muted-foreground"><span className="font-mono">{taskRef(t.id)}</span><span className="ml-auto">{fmtRelative(new Date(t.updatedAt).toISOString(), now)}</span></span>
      <span className="font-medium break-words">{t.title}</span>
      <span className="flex flex-wrap gap-1"><TaskChips t={t} now={now} /></span>
      {t.why && <span className="flex items-start gap-1 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span className="break-words">{t.why}</span></span>}
      {t.subtasks > 0 && <span className="text-xs text-muted-foreground">{t.subtasks} subtask{t.subtasks === 1 ? "" : "s"}</span>}
    </a>
  );
}

/** Status columns (Cancelled folded under them); the columns scroll sideways on a phone. */
export function TasksBoard({ items, counts, href, now }: { items: TaskListItem[]; counts?: Record<TaskStatus, number>; href: (id: number) => string; now: number }) {
  const by = (s: TaskStatus) => items.filter((t) => t.status === s);
  const cancelled = by("cancelled");
  return (
    <div className="flex flex-col gap-3">
      <div role="list" aria-label="Task board" className="flex snap-x gap-3 overflow-x-auto pb-2">
        {BOARD_COLUMNS.map((s) => {
          const all = by(s);
          const shown = s === "done" ? all.slice(0, DONE_SHOWN) : all;
          return (
            <section key={s} role="listitem" aria-label={STATUS_LABEL[s]} className="flex w-[78vw] max-w-72 min-w-60 shrink-0 snap-start flex-col gap-2 rounded-lg bg-muted/40 p-2 sm:w-64">
              <h3 className="flex items-center gap-2 px-1 text-xs font-semibold"><ToneBadge tone={STATUS_TONE[s]}>{STATUS_LABEL[s]}</ToneBadge><span className="text-muted-foreground">{counts?.[s] ?? all.length}</span></h3>
              {shown.length === 0 ? <p className="px-1 py-2 text-xs text-muted-foreground">Nothing here.</p> : shown.map((t) => <Card key={t.id} t={t} href={href(t.id)} now={now} />)}
              {s === "done" && all.length > shown.length && <p className="px-1 text-xs text-muted-foreground">Latest {DONE_SHOWN} of {counts?.done ?? all.length}. The list shows the rest.</p>}
            </section>
          );
        })}
      </div>
      {(cancelled.length > 0 || (counts?.cancelled ?? 0) > 0) && (
        <details className="rounded-lg border p-2 text-sm">
          <summary className="min-h-8 cursor-pointer text-xs font-medium max-sm:min-h-11 max-sm:leading-[2.75rem]">Cancelled ({counts?.cancelled ?? cancelled.length})</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{cancelled.map((t) => <Card key={t.id} t={t} href={href(t.id)} now={now} />)}</div>
        </details>
      )}
    </div>
  );
}
