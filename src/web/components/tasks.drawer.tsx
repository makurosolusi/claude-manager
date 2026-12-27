import type { ReactNode } from "react";
import { SidePanel } from "@/components/side.panel.tsx";
import { TaskBody, TaskButtons, useTaskDetail } from "@/components/task.body.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { TaskChips } from "@/components/tasks.board.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import { cardTitle } from "@/lib/tasks.docs.ts";
import { TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { taskRef, type Task } from "../../tasks/tasks.types.ts";

export { historyText } from "@/components/task.body.tsx";

const SAY = words({ task: "Task", loading: "Loading…" }, { task: "Tugas", loading: "Memuat…" });

interface Props {
  /** The open task, or null when the drawer is closed. */
  taskId: number | null;
  onClose: () => void;
  /** No priority and comment controls (read-only dashboard). */
  readOnly: boolean;
  taskHref: (id: number) => string;
  chatHref: (t: Task) => string | null;
  /** A write went through: the board reads again. */
  onChanged: () => void;
  now: number;
  /** The task's life over time, when it was opened from a bar of the timeline. */
  life?: ReactNode;
  /** Every chat of every project; absent while not read, and the verdict then offers nothing that needs one. */
  managers?: readonly ManagerRow[];
  /** Privacy mode; unknown counts as on. */
  hidePaths?: boolean;
}

/** The task drawer: what it is, who works on it and what it cost, the evidence, and its history; the owner can change priority and comment. */
export function TaskDrawer({ taskId, onClose, readOnly, taskHref, chatHref, onChanged, now, life, managers, hidePaths }: Props) {
  const c = useTaskDetail(taskId, { onChanged, now, managers, hidePaths });
  const { d, error, verdict } = c;
  const t = d?.task;
  const chat = t ? chatHref(t) : null;
  const say = SAY();
  return (
    <>
    {c.toasts}
    <SidePanel open={taskId != null} title={t ? `${taskRef(t.id)} ${cardTitle(t)}` : taskId != null ? taskRef(taskId) : say.task} description={t && <span className="flex flex-wrap items-center gap-1"><ToneBadge tone={STATUS_TONE[t.status]} icon={TASK_STATUS_ICON[t.status]}>{STATUS_LABEL()[t.status]}</ToneBadge><TaskChips t={t} now={now} /></span>} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 text-sm sm:px-6">
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        {!d && !error &&<div role="status" aria-label={say.loading} className="h-5 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" />}
        {d && verdict && (
          <>
            <VerdictLine level={verdict.level} title={verdict.title} line=""
              action={c.back === null && <span className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row"><TaskButtons c={c} chat={chat} readOnly={readOnly} /></span>} />
            <TaskBody c={c} chat={chat} readOnly={readOnly} taskHref={taskHref} now={now} life={life} />
          </>
        )}
      </div>
    </SidePanel>
    </>
  );
}
