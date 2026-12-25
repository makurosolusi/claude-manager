// The Tasks card: the team's queue in the same smart rows, head and order as "My requests" (docs/plans/smart-request-cards.md).
import { useCallback, useRef, useState } from "react";
import type { Board, Step } from "../../board/board.types.ts";
import type { TaskStatus } from "../../tasks/tasks.types.ts";
import { matchesSearch, searchWords } from "../../tasks/search.match.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { nextNotice, type Notice } from "@/components/requests.actions.tsx";
import { FIND_WORDS, NothingMatches, useCardSearch } from "@/components/search.results.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { SmartHead, SmartHeading } from "@/components/smart.sections.tsx";
import { Toast } from "@/components/toaster.tsx";
import { topicOfStep } from "@/components/topic.tag.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cardCount, countedWords, type CardCount } from "@/components/workspace.dock.cards.tsx";
import { TaskRow } from "@/components/workspace.dock.work.row.tsx";
import { type DoneRow, useDoneTasks } from "@/components/workspace.dock.work.tabs.ts";
import { ACTION_TOAST_MS } from "@/components/workspace.toast.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { useNow } from "@/lib/now.ts";
import { finishedIds } from "@/lib/overview.suggest.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { setStatus } from "@/lib/tasks.client.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { TASK_SECTIONS, taskNumber, taskOrder, taskSection, type TaskItem, type TaskMove, type TaskSection } from "@/lib/tasks.smart.ts";
import { TASK_WORDS } from "@/lib/tasks.smart.words.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";

/** How many rows one page of the card lists; "See all work" opens the Tasks tab. */
export const PART_TOP = SHOW_MORE_WIDGET;

/**
 * The team's queue: what comes next, what the manager still checks, what is stuck, what runs and what is done. What is parked on the
 * owner is in none (the Needs you card has it), nor are his requests themselves (My requests has them); `yours`: one of those is open.
 */
export function workSummary(board: Pick<Board, "steps">) {
  const team = board.steps.filter((s) => s.from?.kind !== "own");
  const of = (state: Step["state"]) => team.filter((s) => s.state === state && (state === "done" || state === "doing" || !s.parked));
  const [next, check, stuck, doing, done] = [of("next"), of("review"), of("blocked"), of("doing"), of("done")];
  const yours = board.steps.some((s) => s.from?.kind === "own" && s.state !== "done");
  return { next, check, stuck, doing, done, yours, waiting: next.length + check.length + stuck.length };
}

export const workCount = (board: Board | null) => cardCount(board ? workSummary(board).waiting : 0, TASK_WORDS().one, TASK_WORDS().many);

/** The one line of the card while closed ("21 waiting for the team · 2 in progress"), beside `count`. */
export function workMeta(board: Board | null, count?: CardCount): string {
  if (!board) return "";
  const w = workSummary(board);
  const t = TASK_WORDS();
  return [w.waiting && countedWords(w.waiting, t.waiting, count), w.doing.length && t.inProgress(w.doing.length)].filter(Boolean).join(" · ") || (w.yours ? t.noneNow : t.queued);
}

/** The Tasks `status` filter each section's "See all work" link opens. */
export const WORK_STATUSES: Record<TaskSection, string> = { next: "todo", check: "review", stuck: "blocked", doing: "in_progress", done: "done,cancelled" };

/** Finished tasks as read from the list; before it answers, the board's own done steps. */
export function doneItems(rows: readonly DoneRow[] | null, board: readonly Step[]): TaskItem[] {
  if (!rows) return board.map((step) => ({ step, endedAt: step.movedAt ?? null }));
  return rows.map((d) => ({ step: { id: d.id, text: d.title, state: "done", createdAt: d.createdAt, from: d.from }, cancelled: d.cancelled, endedAt: d.at }));
}

/** Moves a task and says so, with Undo. A task that moved meanwhile is left as it is. */
export async function moveTask(id: number, from: TaskStatus, to: TaskStatus, said: string, tell: (n: Notice) => void, settled: () => void): Promise<boolean> {
  const t = REQUEST_WORDS();
  const failed = (e: unknown) => {
    console.warn(`tasks: moving T-${id} from ${from} to ${to} failed: ${e instanceof Error ? e.message : String(e)}`);
    tell({ tone: "danger", text: e instanceof ApiWriteError && e.status === 409 ? t.changed : t.actFailed });
    settled();
  };
  try {
    await setStatus(id, to, from);
  } catch (e) {
    failed(e);
    return false;
  }
  const undo = () => void setStatus(id, from, to, true).then(() => { tell({ tone: "success", text: t.said.undone }); settled(); }, failed);
  tell({ tone: "success", text: said, undo });
  return true;
}

interface WorkBodyProps {
  board: Board | null;
  onOpenBoard?: () => void;
  onAsk?: () => void;
  readOnly?: boolean;
  /** Rows on one page. */
  size?: number;
}

export function WorkBody({ board, onAsk, readOnly = false, size = PART_TOP }: WorkBodyProps) {
  const [filter, setFilter] = useState<TaskSection | null>(null);
  // The state a task had when he moved it: its button stays away until the board shows another.
  const [acting, setActing] = useState<Record<string, Step["state"]>>({});
  const [notice, setNotice] = useState<ReturnType<typeof nextNotice> | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  const tell = useCallback((n: Notice) => setNotice((shown) => nextNotice(shown, n)), []);
  const tasksLink = useTasksLink();
  const his = finishedIds(useNeeds().view);
  const now = useNow();
  const noWrite = useWriteMode() === false;
  const w = board && workSummary(board);
  const fetched = useDoneTasks(board?.managerId, `${w?.done.length ?? 0}`);
  // Open tasks are all on the board and filtered here; the finished ones that match are asked from the server.
  const search = useCardSearch(FIND_WORDS().tasks);
  const find = searchWords(search.q);
  const found = useDoneTasks(find.length ? board?.managerId : undefined, `${w?.done.length ?? 0}`, search.q.trim());
  const hit = (step: Step) => matchesSearch(find, taskNumber(step.id), step.text);

  const steps = w ? [...w.stuck, ...w.check, ...w.doing, ...w.next].filter(hit) : [];
  const done = !w ? [] : !find.length ? doneItems(fetched.rows, w.done) : found.rows ? doneItems(found.rows, []) : doneItems(null, w.done).filter((i) => hit(i.step));
  const items = taskOrder([...steps.map((step) => ({ step })), ...done]);
  const error = find.length ? found.error : fetched.error;
  const count = (section: TaskSection) => items.filter((i) => taskSection(i) === section).length;
  // A filter that ran empty lets go by itself.
  const active = filter && count(filter) > 0 ? filter : null;
  const matched = active ? items.filter((i) => taskSection(i) === active) : items;
  const box = useRef<HTMLDivElement>(null);
  const idOf = (i: TaskItem) => i.step.id;
  const ordered = inKeyOrder(matched, useStill(matched.map(idOf), () => box.current), idOf);
  const { visible, pager } = usePager(ordered, size);

  const t = TASK_WORDS();
  const r = REQUEST_WORDS();
  if (!w) return <p className="text-xs text-muted-foreground">{t.none}</p>;

  const write = !readOnly && !noWrite;
  const move = (step: Step, from: TaskStatus, to: TaskStatus, said: string, then?: () => void) => {
    const settled = () => setActing(({ [step.id]: _, ...rest }) => rest);
    setActing((a) => ({ ...a, [step.id]: step.state }));
    void moveTask(taskNumber(step.id)!, from, to, said, tell, settled).then((ok) => { if (ok) then?.(); });
  };
  const onMove = (step: Step, m: TaskMove) => move(step, m.from, m.to, m.act === "accept" ? r.said.accept : t.resumed);
  const onReopen = (step: Step) => move(step, "review", "in_progress", onAsk ? r.said.reopenPointed : r.said.reopen, onAsk && (() => { pickTask(taskNumber(step.id)!, stripTaskId(step.text)); onAsk(); }));
  const part = (key: TaskSection) => ({ key, label: t.sections[key], count: count(key) });

  return (
    <>
      {notice && (
        // Keyed by its number: a second one gets its own full time.
        <Toast key={notice.n} tone={notice.tone} onClose={closeNotice} autoDismissMs={ACTION_TOAST_MS} action={notice.undo && { label: r.undo, onClick: notice.undo }}>{notice.text}</Toast>
      )}
      {search.field}
      {items.length === 0 ? (find.length ? (
        <div className="flex min-w-0 items-start justify-between gap-2">
          {found.rows || found.error ? <NothingMatches q={search.q} onClear={search.clear} /> : <p role="status" className="text-xs text-muted-foreground">{r.loading}</p>}
          {search.button}
        </div>
      ) : <p className="text-xs text-muted-foreground">{w.yours ? t.yoursOnly : t.queued}</p>) : (
        <>
          <SmartHead end={search.button} label={t.filter} moreLabel={t.more} active={active} onPick={setFilter}
            shown={[{ ...part("stuck"), tone: "danger" }, { ...part("check"), tone: "success" }, { ...part("doing"), tone: "info" }, { ...part("next"), tone: "neutral" }]}
            more={[part("done")]} />
          <div ref={box} className="@container flex min-w-0 flex-col gap-2">
            <ul aria-label={t.list} className="flex min-w-0 flex-col">
              {visible.flatMap((item, i) => {
                const section = taskSection(item);
                const { step } = item;
                return [
                  (i === 0 || taskSection(visible[i - 1]!) !== section) && <li key={`heading:${section}:${i}`} className="min-w-0"><SmartHeading title={t.sections[section]} count={count(section)} /></li>,
                  <TaskRow key={step.id} item={item} now={now} his={his.has(step.id)} topic={topicOfStep(board.topics, step.id)}
                    run={board.now.find((n) => n.task.startsWith(`${step.id} `))}
                    onAsk={readOnly ? undefined : onAsk} onMove={write && acting[step.id] !== step.state ? onMove : undefined} onReopen={write && acting[step.id] !== step.state ? onReopen : undefined} />,
                ];
              })}
            </ul>
            <Pager {...pager} label={t.list} />
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed(error)}</p>}
      <a href={tasksLink({ ...(active ? { status: WORK_STATUSES[active] } : {}), ...(find.length ? { q: search.q.trim() } : {}) })} className={cn("self-start rounded-sm text-xs text-primary hover:underline", TAP, TAP_SPACE, FOCUS)}>{t.all}</a>
    </>
  );
}
