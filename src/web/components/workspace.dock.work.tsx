// The Tasks card: the team's queue in the same smart rows, head and order as "My requests" (docs/plans/smart-request-cards.md).
import { useCallback, useRef, useState } from "react";
import type { Board, Step } from "../../board/board.types.ts";
import type { TaskStatus } from "../../tasks/tasks.types.ts";
import { matchesSearch, searchWords } from "../../tasks/search.match.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { nextNotice, type Notice } from "@/components/requests.actions.tsx";
import { MatchLine, type CardSearch } from "@/components/search.results.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { SmartHead, SmartHeading } from "@/components/smart.sections.tsx";
import { Toast } from "@/components/toaster.tsx";
import { topicOfStep } from "@/components/topic.tag.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cardCount, NothingNow } from "@/components/workspace.dock.cards.tsx";
import { TriangleAlert } from "lucide-react";
import { ActBefore, Mark } from "@/components/workspace.dock.marks.tsx";
import { LOOK, TaskRow } from "@/components/workspace.dock.work.row.tsx";
import { type DoneRow, useDoneTasks } from "@/components/workspace.dock.work.tabs.ts";
import { ACTION_TOAST_MS } from "@/components/workspace.toast.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { useNow } from "@/lib/now.ts";
import { finishedIds } from "@/lib/overview.suggest.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { setStatus } from "@/lib/tasks.client.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { taskNumber, taskOrder, taskSection, type TaskItem, type TaskMove, type TaskSection } from "@/lib/tasks.smart.ts";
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

/** Beside the title: every unfinished task the card lists. */
export const workCount = (board: Board | null) => {
  const w = board && workSummary(board);
  return cardCount(w ? w.waiting + w.doing.length : 0, TASK_WORDS().one, TASK_WORDS().many);
};

/** The one line of the card while closed ("21 waiting for the team · 2 in progress"). */
export function workMeta(board: Board | null): string {
  if (!board) return "";
  const w = workSummary(board);
  const t = TASK_WORDS();
  return [w.waiting && `${w.waiting} ${t.waiting}`, w.doing.length && t.inProgress(w.doing.length)].filter(Boolean).join(" · ") || (w.yours ? t.noneNow : t.queued);
}

/** Every status that is not finished. */
const OPEN_STATUSES = "backlog,todo,in_progress,review,blocked";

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
  /** Its button is in the header above. */
  search?: CardSearch;
}

export function WorkBody({ board, onAsk, readOnly = false, size = PART_TOP, search }: WorkBodyProps) {
  // Per chat, and over a reload: the chip he picked stays picked.
  const chosen = useHeld<TaskSection | null>(heldName("ui:work.filter", board?.managerId ?? ""));
  const filter = chosen.data ?? null;
  const setFilter = chosen.hold;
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
  // Open tasks are all on the board; which match, and the finished ones, are asked from the server, so both look in the same texts.
  const q = search?.q.trim() ?? "";
  const find = searchWords(q);
  const searched = find.length ? board?.managerId : undefined;
  const found = useDoneTasks(searched, `${w?.done.length ?? 0}`, q);
  const open = useDoneTasks(searched, `${w?.waiting ?? 0}:${w?.doing.length ?? 0}`, q, OPEN_STATUSES);
  // By title and number at once, before the server has answered.
  const hit = (step: Step) => matchesSearch(find, taskNumber(step.id), step.text) || !!open.rows?.some((o) => o.id === step.id);

  const steps = w ? [...w.stuck, ...w.check, ...w.doing, ...w.next].filter(hit) : [];
  const done = !w ? [] : !find.length ? doneItems(fetched.rows, w.done) : found.rows ? doneItems(found.rows, []) : doneItems(null, w.done).filter((i) => hit(i.step));
  const items = taskOrder([...steps.map((step) => ({ step })), ...done]);
  const error = find.length ? found.error ?? open.error : fetched.error;
  // A page holds so many finished ones; past that the server's own total is said.
  const matches = steps.length + (found.total ?? done.length);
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
  if (!w) return <NothingNow>{t.none}</NothingNow>;

  const write = !readOnly && !noWrite;
  const move = (step: Step, from: TaskStatus, to: TaskStatus, said: string, then?: () => void) => {
    const settled = () => setActing(({ [step.id]: _, ...rest }) => rest);
    setActing((a) => ({ ...a, [step.id]: step.state }));
    void moveTask(taskNumber(step.id)!, from, to, said, tell, settled).then((ok) => { if (ok) then?.(); });
  };
  const onMove = (step: Step, m: TaskMove) => move(step, m.from, m.to, m.act === "accept" ? r.said.accept : t.resumed);
  const onReopen = (step: Step) => move(step, "review", "in_progress", onAsk ? r.said.reopenPointed : r.said.reopen, onAsk && (() => { pickTask(taskNumber(step.id)!, stripTaskId(step.text)); onAsk(); }));
  const part = (key: TaskSection) => ({ key, label: t.sections[key], count: count(key) });
  const inBar = (key: TaskSection) => ({ ...part(key), tone: LOOK[key][0], Icon: LOOK[key][1] });

  return (
    <>
      {notice && (
        // Keyed by its number: a second one gets its own full time.
        <Toast key={notice.n} tone={notice.tone} onClose={closeNotice} autoDismissMs={ACTION_TOAST_MS} action={notice.undo && { label: r.undo, onClick: notice.undo }}>{notice.text}</Toast>
      )}
      {search?.field}
      {/* The count waits for both reads; when one could not be read, the error below says so. */}
      {find.length > 0 && (found.rows && open.rows ? <MatchLine q={q} n={matches} onClear={search?.clear} /> : !error && <p role="status" className="text-xs text-muted-foreground"><ActBefore act="look" />{r.loading}</p>)}
      {items.length === 0 ? !find.length && <NothingNow mark={w.yours ? undefined : <Mark icon={LOOK.next[1]} />}>{w.yours ? t.yoursOnly : t.queued}</NothingNow> : (
        <>
          {/* With one state the bar and its chip only repeat the heading under them. */}
          {(active || new Set(items.map(taskSection)).size > 1) && (
            <SmartHead label={t.filter} moreLabel={t.more} active={active} onPick={setFilter}
              shown={[inBar("stuck"), inBar("check"), inBar("doing"), inBar("next")]}
              more={[part("done")]} />
          )}
          <div ref={box} className="@container flex min-w-0 flex-col gap-2">
            <ul aria-label={t.list} className="flex min-w-0 flex-col">
              {visible.flatMap((item, i) => {
                const section = taskSection(item);
                const { step } = item;
                return [
                  (i === 0 || taskSection(visible[i - 1]!) !== section) && <li key={`heading:${section}:${i}`} className="min-w-0"><SmartHeading title={t.sections[section]} count={count(section)} /></li>,
                  <TaskRow key={step.id} item={item} now={now} his={his.has(step.id)} topic={topicOfStep(board.topics, step.id)}
                    walk={ordered.filter((i) => taskSection(i) === section).map((i) => taskNumber(i.step.id)).join(" ")}
                    run={board.now.find((n) => n.task.startsWith(`${step.id} `))}
                    onAsk={readOnly ? undefined : onAsk} onMove={write && acting[step.id] !== step.state ? onMove : undefined} onReopen={write && acting[step.id] !== step.state ? onReopen : undefined} />,
                ];
              })}
            </ul>
            <Pager {...pager} finished={ordered.filter((i) => i.step.state === "done").length} label={t.list} />
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{t.failed(error)}</p>}
      <a href={tasksLink({ ...(active ? { status: WORK_STATUSES[active] } : {}), ...(find.length ? { q } : {}) })} className={cn("self-start rounded-sm text-xs text-primary hover:underline", TAP, TAP_SPACE, FOCUS)}>{t.all}</a>
    </>
  );
}
