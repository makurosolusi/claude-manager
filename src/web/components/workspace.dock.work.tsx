import { type ReactNode, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ListChecks, Loader } from "lucide-react";
import type { Board, Step } from "../../board/board.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { debtLine } from "@/components/work.card.debt.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { type DoneRow, loadWorkTab, saveWorkTab, useDoneTasks, WORK_TABS, type WorkTab } from "@/components/workspace.dock.work.tabs.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { ago } from "@/lib/reminders.view.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { STUCK_WHY } from "../../tasks/tasks.types.ts";

/** How many rows a tab lists first; "Show more" adds SHOW_MORE_WIDGET at a time, "See all work" opens the board. */
export const TAB_TOP = SHOW_MORE_WIDGET;

/** Something the owner must act on: a finished task to check, a stuck one, or a question (no task). */
export interface NeedRow { step?: Step; reason: string; tone: "warning" | "danger" }

const who = (owner?: string) => (owner ? owner[0]!.toUpperCase() + owner.slice(1) : undefined);

/** Why a review or blocked task needs the owner, in plain words. */
function needOf(s: Step): NeedRow {
  if (s.state === "blocked") return { step: s, tone: "danger", reason: s.why ? `Stuck: ${s.why}` : "Stuck. Open to see why." };
  const name = who(s.owner);
  // The ticker's flag on a Review task that did not close for hours (merge not detected, unverified, …): say so instead of "Check it".
  const stuck = s.why?.startsWith(`${STUCK_WHY}:`) ? s.why : null;
  return { step: s, tone: "warning", reason: `${name ? `${name} finished` : "Finished"}. ${stuck ? `${stuck}.` : "Check it."}` };
}

/** The Work widget's content: what needs the owner (review, then blocked, then questions), what is in progress, what waits next, and what is done. */
export function workSummary(board: Pick<Board, "steps" | "debt">) {
  const of = (state: Step["state"]) => board.steps.filter((s) => s.state === state);
  const questions = board.debt.filter((d) => d.kind === "question").map((d): NeedRow => {
    const text = debtLine(d.text.replace(/^waits on you:\s*/i, ""));
    return { tone: "warning", reason: text ? `Waiting for your answer: ${text}` : "Waiting for your answer" };
  });
  const needs = [...of("review").map(needOf), ...of("blocked").map(needOf), ...questions];
  const doing = of("doing");
  const queued = of("next");
  const done = of("done");
  return { needs, doing, queued, next: queued.length, done, total: needs.length + doing.length + queued.length };
}

/** The one-line summary of the Work widget while it is closed; zero parts are left out. */
export function workMeta(board: Board | null): string {
  if (!board) return "";
  const w = workSummary(board);
  const parts = [w.needs.length && `${w.needs.length} ${w.needs.length === 1 ? "needs" : "need"} you`, w.doing.length && `${w.doing.length} in progress`, w.next && `${w.next} up next`];
  return parts.filter(Boolean).join(" · ") || "All clear";
}

const TONE_ICON = { warning: AlertTriangle, danger: Ban } as const;

/** One row of a tab: a task (its title, 2 lines at most) or a question, and one line on who has it, why it needs the owner or when it ended. */
interface Row { key: string; step?: Step; reason: string; tone?: NeedRow["tone"]; live?: boolean }

/** One task row. A task links to the Tasks tab. `live`: a pulsing dot (in progress). */
function WorkRow({ step, reason, tone, live = false }: Omit<Row, "key">) {
  const taskHref = useTaskHref();
  const Icon = tone && TONE_ICON[tone];
  const title = step && stripTaskId(step.text);
  const body = (
    <>
      {title && <span title={title} className="line-clamp-2 min-w-0 break-words">{title}</span>}
      <span className={cn("flex min-w-0 items-center gap-1 text-xs", tone ? TONE_CLASSES[tone].text : "text-muted-foreground")}>
        {Icon && <Icon aria-hidden className="size-3.5 shrink-0 self-start" />}
        {live && <LiveDot label="In progress" />}
        <span title={reason} className={cn("min-w-0", tone ? "line-clamp-2 break-words" : "truncate")}>{reason}</span>
      </span>
    </>
  );
  const box = "flex min-h-8 min-w-0 flex-col gap-0.5 rounded-md px-2 py-1 text-sm max-sm:min-h-11";
  return <li className="min-w-0">{step ? <a href={taskHref(step.id)} className={cn(box, "hover:bg-accent", FOCUS)}>{body}</a> : <div className={box}>{body}</div>}</li>;
}

/** "Done 3h ago", "Cancelled 2d ago", or just the word when the time is unknown. */
export const endedLine = (d: Pick<DoneRow, "cancelled" | "at">, now: number) => {
  const word = d.cancelled ? "Cancelled" : "Done";
  return d.at == null ? word : `${word} ${ago(Math.max(0, now - d.at))} ago`;
};

/** A capped list of rows with "Show more (N left)" under it. */
function RowList({ label, rows }: { label: string; rows: Row[] }) {
  const list = useShowMore(rows, { initial: TAB_TOP, step: SHOW_MORE_WIDGET });
  return (
    <>
      <ul aria-label={label} className="-mx-2 flex min-w-0 flex-col">{list.visible.map(({ key, ...r }) => <WorkRow key={key} {...r} />)}</ul>
      <ShowMore left={list.left} onMore={list.more} className="-mx-2" />
    </>
  );
}

const ID = "dock-work";

/** The Tasks `status` filter each tab's "See all work" link opens. */
export const WORK_STATUSES: Record<WorkTab, string> = { todo: "todo,review,blocked", doing: "in_progress", done: "done,cancelled" };

/** Work: tabs To do (what needs the owner, then what waits), In progress and Done, a few rows each with "Show more", and a button for the full board. */
export function WorkBody({ board }: { board: Board | null; onOpenBoard?: () => void }) {
  const [tab, setTab] = useState<WorkTab>(loadWorkTab);
  const tasksLink = useTasksLink();
  const w = board && workSummary(board);
  const fetched = useDoneTasks(board?.managerId, `${w?.done.length ?? 0}`);
  if (!w) return <EmptyState size="compact" icon={ListChecks} title="No tasks yet" line="They appear when this manager plans work." />;
  const now = Date.now();
  const done: DoneRow[] = fetched.rows ?? w.done.map((s) => ({ id: s.id, title: s.text, cancelled: false, at: null }));
  const rows: Record<WorkTab, Row[]> = {
    todo: [
      ...w.needs.map((n, i) => ({ key: n.step?.id ?? `q${i}`, ...n })),
      ...w.queued.map((s) => ({ key: s.id, step: s, reason: s.owner ? `Up next for ${who(s.owner)}` : "Up next" })),
    ],
    doing: w.doing.map((s) => ({ key: s.id, step: s, live: true, reason: s.owner ? `${who(s.owner)} is working on it` : "Someone is working on it" })),
    done: done.map((d) => ({ key: d.id, step: { id: d.id, text: d.title, state: "done" }, reason: endedLine(d, now) })),
  };
  const empty: Record<WorkTab, ReactNode> = {
    todo: <EmptyState size="compact" icon={ListChecks} title="All clear" line="Nothing is waiting on you and nothing is queued." action={{ label: "Open Tasks", href: tasksLink() }} />,
    doing: <EmptyState size="compact" icon={Loader} title="Nothing in progress" line="A task shows here while someone works on it." />,
    done: fetched.error && !done.length
      ? <EmptyState size="compact" icon={CheckCircle2} title="Could not load finished work" line={fetched.error} />
      : <EmptyState size="compact" icon={CheckCircle2} title="Nothing finished yet" line="Finished and cancelled tasks show here, newest first." />,
  };
  const choose = (t: WorkTab) => { setTab(t); saveWorkTab(t); };
  const label = WORK_TABS.find((t) => t.id === tab)!.label;
  return (
    <>
      <Tabs variant="segment" dense label="Work" idBase={ID} value={tab} onChange={choose} items={WORK_TABS.map((t) => ({ ...t, count: rows[t.id].length || undefined }))} />
      <div role="tabpanel" id={`${ID}-panel-${tab}`} aria-labelledby={`${ID}-tab-${tab}`} className="flex min-w-0 flex-col gap-0.5">
        {rows[tab].length ? <RowList key={tab} label={label} rows={rows[tab]} /> : empty[tab]}
      </div>
      <a href={tasksLink({ status: WORK_STATUSES[tab] })} className={`flex min-h-8 items-center justify-center rounded-md border text-sm hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>See all work</a>
    </>
  );
}
