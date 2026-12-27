import { ExternalLink, Laptop } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { PRIORITY_ICON, TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { Button } from "@/components/ui/button.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { baseName } from "@/lib/palette.sources.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { PRIORITY_TONE, priorityLabel, STATUS_LABEL, STATUS_TONE, tokensText, type RemoteRow } from "@/lib/tasks.view.ts";
import { taskRef, type TaskListItem } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

interface ListProps { items: TaskListItem[]; href: (id: number) => string; now: number; more: boolean; onMore: () => void; showProject?: boolean }

const SAY = words(
  {
    tasks: "Tasks", tok: (n: string) => `${n} tok · `, more: "Load more", others: "Other machines", readOnly: "open tasks only, read-only",
    on: (ref: string, title: string, machine: string) => `${ref} ${title} on ${machine}`,
  },
  {
    tasks: "Tasks", tok: (n) => `${n} tok · `, more: "Muat lagi", others: "Mesin lain", readOnly: "hanya tugas terbuka, hanya baca",
    on: (ref, title, machine) => `${ref} ${title} di ${machine}`,
  },
);

/** One row per task: a table from `sm` up, stacked lines on a phone. */
export function TasksList({ items, href, now, more, onMore, showProject = false }: ListProps) {
  const say = SAY();
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label={say.tasks}className="flex flex-col gap-1">
        {items.map((t) => (
          <li key={t.id}>
            <a href={href(t.id)} aria-label={[`${taskRef(t.id)} ${cardTitle(t)}`, showProject && baseName(t.cwd)].filter(Boolean).join(", ")} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-card px-3 py-2 text-sm outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40">
              <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">{taskRef(t.id)}</span>
              <span className="min-w-0 flex-1 basis-40 font-medium break-words">{cardTitle(t)}</span>
              {showProject && <ProjectName name={baseName(t.cwd)} title={t.cwd} className="max-w-full text-xs text-muted-foreground" />}
              <ToneBadge tone={STATUS_TONE[t.status]} icon={TASK_STATUS_ICON[t.status]}>{STATUS_LABEL()[t.status]}</ToneBadge>
              <span className="flex flex-wrap gap-1"><TaskChips t={t} now={now} /></span>
              <span className="ml-auto text-xs text-muted-foreground">{t.tokens != null ? say.tok(tokensText(t.tokens)) : ""}<RelativeTime iso={new Date(t.updatedAt).toISOString()} /></span>
            </a>
          </li>
        ))}
      </ul>
      {more && <Button variant="outline" size="sm" onClick={onMore} className="self-center">{say.more}</Button>}
    </div>
  );
}

/** Open tasks of the other machines: tagged with the machine, read-only, opening on that machine's dashboard. */
export function RemoteTasks({ rows, now }: { rows: RemoteRow[]; now: number }) {
  if (rows.length === 0) return null;
  const say = SAY();
  return (
    <section aria-label={say.others} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{say.others} <span className="text-xs font-normal text-muted-foreground">{say.readOnly}</span></h3>
      <ul className="flex flex-col gap-1">
        {rows.map((r) => {
          const body = (
            <>
              <ToneBadge icon={Laptop}>{r.machine}</ToneBadge>
              <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">{taskRef(r.task.id)}</span>
              <span className="min-w-0 flex-1 basis-40 font-medium break-words">{r.task.title}</span>
              <ToneBadge tone={STATUS_TONE[r.task.status]} icon={TASK_STATUS_ICON[r.task.status]}>{STATUS_LABEL()[r.task.status]}</ToneBadge>
              {r.task.priority !== 2 && <ToneBadge tone={PRIORITY_TONE[r.task.priority]} icon={PRIORITY_ICON[r.task.priority]}>{priorityLabel(r.task.priority)}</ToneBadge>}
              <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={new Date(r.task.updatedAt).toISOString()} /></span>
              {r.href && <ExternalLink aria-hidden className="size-3.5 text-muted-foreground" />}
            </>
          );
          const cls = "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-card px-3 py-2 text-sm";
          return (
            <li key={`${r.machine}:${r.task.id}`}>
              {r.href ? <a href={r.href} target="_blank" rel="noreferrer" aria-label={say.on(taskRef(r.task.id), r.task.title, r.machine)} className={`${cls} hover:bg-accent`}>{body}</a> : <div className={cls}>{body}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
