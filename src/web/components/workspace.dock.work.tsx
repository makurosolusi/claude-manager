import type { ReactNode } from "react";
import { AlertTriangle, Ban, ListChecks } from "lucide-react";
import type { Board, Step } from "../../board/board.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { debtLine } from "@/components/work.card.debt.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { stripTaskId } from "@/lib/task.title.ts";

/** How many rows "Needs you" lists first; "Show more" adds SHOW_MORE_WIDGET at a time, "See all work" opens the board. */
export const NEEDS_TOP = 3;
/** How many rows "In progress" lists first (with NEEDS_TOP, the widget's 5). */
export const DOING_TOP = 2;

/** Something the owner must act on: a finished task to check, a stuck one, or a question (no task). */
export interface NeedRow { step?: Step; reason: string; tone: "warning" | "danger" }

const who = (owner?: string) => (owner ? owner[0]!.toUpperCase() + owner.slice(1) : undefined);

/** Why a review or blocked task needs the owner, in plain words. */
function needOf(s: Step): NeedRow {
  if (s.state === "blocked") return { step: s, tone: "danger", reason: s.why ? `Stuck: ${s.why}` : "Stuck. Open to see why." };
  const name = who(s.owner);
  return { step: s, tone: "warning", reason: name ? `${name} finished. Check it.` : "Finished. Check it." };
}

/** The Work widget's content: what needs the owner (review, then blocked, then questions), what is in progress, and how many wait next. */
export function workSummary(board: Pick<Board, "steps" | "debt">) {
  const of = (state: Step["state"]) => board.steps.filter((s) => s.state === state);
  const questions = board.debt.filter((d) => d.kind === "question").map((d): NeedRow => {
    const text = debtLine(d.text.replace(/^waits on you:\s*/i, ""));
    return { tone: "warning", reason: text ? `Waiting for your answer: ${text}` : "Waiting for your answer" };
  });
  const needs = [...of("review").map(needOf), ...of("blocked").map(needOf), ...questions];
  const doing = of("doing");
  const next = of("next").length;
  return { needs, doing, next, total: needs.length + doing.length + next };
}

/** The one-line summary of the Work widget while it is closed; zero parts are left out. */
export function workMeta(board: Board | null): string {
  if (!board) return "";
  const w = workSummary(board);
  const parts = [w.needs.length && `${w.needs.length} ${w.needs.length === 1 ? "needs" : "need"} you`, w.doing.length && `${w.doing.length} in progress`, w.next && `${w.next} up next`];
  return parts.filter(Boolean).join(" · ") || "All clear";
}

const TONE_ICON = { warning: AlertTriangle, danger: Ban } as const;

/** One task row: its title (2 lines at most) and one line on who has it or why it needs the owner. A task links to the Tasks tab. `live`: a pulsing dot (in progress). */
function WorkRow({ step, reason, tone, live = false }: { step?: Step; reason: string; tone?: NeedRow["tone"]; live?: boolean }) {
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

/** A titled group of rows with "Show more (N left)" under it; the count shows only when rows are hidden. */
function Group({ title, all, left, onMore, children }: { title: string; all: number; left: number; onMore: () => void; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-0.5">
      <h3 className="text-xs font-medium text-muted-foreground">{left > 0 ? `${title} (${all})` : title}</h3>
      <ul className="-mx-2 flex min-w-0 flex-col">{children}</ul>
      <ShowMore left={left} onMore={onMore} className="-mx-2" />
    </section>
  );
}

/** Work: what needs the owner, what is in progress (a few rows each, more on "Show more"), a count of what is next, and a button for the full board. */
export function WorkBody({ board, onOpenBoard }: { board: Board | null; onOpenBoard: () => void }) {
  const w = board && workSummary(board);
  const needs = useShowMore(w?.needs ?? [], { initial: NEEDS_TOP, step: SHOW_MORE_WIDGET });
  const doing = useShowMore(w?.doing ?? [], { initial: DOING_TOP, step: SHOW_MORE_WIDGET });
  return (
    <>
      {!w && <EmptyState size="compact" icon={ListChecks} title="No tasks yet" line="They appear when this manager plans work." />}
      {w && w.total === 0 && <EmptyState size="compact" icon={ListChecks} title="All clear" line="Nothing needs you. No work in progress." />}
      {needs.visible.length > 0 && (
        <Group title="Needs you" all={w!.needs.length} left={needs.left} onMore={needs.more}>
          {needs.visible.map((n, i) => <WorkRow key={n.step?.id ?? `q${i}`} {...n} />)}
        </Group>
      )}
      {doing.visible.length > 0 && (
        <Group title="In progress" all={w!.doing.length} left={doing.left} onMore={doing.more}>
          {doing.visible.map((s) => <WorkRow key={s.id} step={s} live reason={s.owner ? `${who(s.owner)} is working on it` : "Someone is working on it"} />)}
        </Group>
      )}
      {!!w?.next && <p className="text-xs text-muted-foreground">{`Up next: ${w.next} ${w.next === 1 ? "task" : "tasks"}`}</p>}
      <button type="button" onClick={onOpenBoard} className={`flex min-h-8 items-center justify-center rounded-md border text-sm hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>See all work</button>
    </>
  );
}
