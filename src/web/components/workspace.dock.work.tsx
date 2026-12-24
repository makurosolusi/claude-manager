import { useState } from "react";
import { AlertTriangle, Ban } from "lucide-react";
import type { Board, Step, Topic } from "../../board/board.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { TopicTag, topicOfStep } from "@/components/topic.tag.tsx";
import { SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { AskTask, useTaskHref } from "@/components/work.board.tsx";
import { rowName } from "@/lib/workspace.journey.ts";
import { cardCount, countedWords, type CardCount } from "@/components/workspace.dock.cards.tsx";
import { type DoneRow, loadWorkPart, saveWorkPart, useDoneTasks, WORK_PARTS, type WorkPart } from "@/components/workspace.dock.work.tabs.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { finishedIds } from "@/lib/overview.suggest.ts";
import { ago } from "@/lib/reminders.view.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { STUCK_WHY } from "../../tasks/tasks.types.ts";
import { fmtDuration, fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const MINUTE_MS = 60_000;

/** How many rows a part lists first; "Show more" adds SHOW_MORE_WIDGET at a time, "See all work" opens the Tasks tab. */
export const PART_TOP = SHOW_MORE_WIDGET;

const SAY = words(
  {
    one: "task waiting for the team", many: "tasks waiting for the team", waiting: "waiting for the team", inProgress: (n: number) => `${n} in progress`, queued: "Nothing queued",
    finished: (name?: string) => (name ? `${name} finished` : "Finished"), see: (said: string) => `${said}. See if the result is what you asked for.`, checks: (said: string) => `${said}. The manager checks it.`,
    live: "In progress", done: "Done", cancelled: "Cancelled", ended: (word: string, ms: number) => `${word} ${ago(ms)} ago`, none: "No tasks yet. They appear when this manager plans work.",
    upNext: (name?: string) => (name ? `Up next for ${name}` : "Up next"), stuck: (why?: string) => (why ? `Stuck: ${why}` : "Stuck. Open to see why."),
    working: (name?: string) => (name ? `${name} is working on it` : "Someone is working on it"), group: "Work", all: "See all work",
    failed: (why: string) => `Could not load finished work: ${why}`, nothing: "Nothing finished yet.",
    parts: { next: "next", check: "to check", stuck: "stuck", doing: "now", done: "Done" },
  },
  {
    one: "tugas menunggu tim", many: "tugas menunggu tim", waiting: "menunggu tim", inProgress: (n) => `${fmtInt(n)} sedang dikerjakan`, queued: "Kosong",
    finished: (name) => (name ? `${name} selesai` : "Selesai"), see: (said) => `${said}. Cek apakah hasilnya sesuai permintaan Anda.`, checks: (said) => `${said}. Manager sedang memeriksanya.`,
    live: "Sedang dikerjakan", done: "Selesai", cancelled: "Dibatalkan", ended: (word, ms) => `${word} ${fmtDuration(Math.max(ms, MINUTE_MS))} lalu`, none: "Belum ada tugas. Tugas muncul saat manager ini merencanakan pekerjaan.",
    upNext: (name) => (name ? `Berikutnya untuk ${name}` : "Berikutnya"), stuck: (why) => (why ? `Macet: ${why}` : "Macet. Buka untuk melihat sebabnya."),
    working: (name) => (name ? `${name} sedang mengerjakannya` : "Sedang ada yang mengerjakan"), group: "Tugas", all: "Lihat semua tugas",
    failed: (why) => `Tugas yang selesai tidak bisa dimuat: ${why}`, nothing: "Belum ada yang selesai.",
    parts: { next: "berikutnya", check: "perlu dicek", stuck: "macet", doing: "dikerjakan", done: "Selesai" },
  },
);

const who = (owner?: string)=> (owner ? owner[0]!.toUpperCase() + owner.slice(1) : undefined);

/** The team's queue: what comes next, what the manager still checks, what is stuck, what runs and what is done. What is parked on the owner is in none: the Needs you card has it. */
export function workSummary(board: Pick<Board, "steps">) {
  const of = (state: Step["state"]) => board.steps.filter((s) => s.state === state && (state === "done" || state === "doing" || !s.parked));
  const [next, check, stuck, doing, done] = [of("next"), of("review"), of("blocked"), of("doing"), of("done")];
  return { next, check, stuck, doing, done, waiting: next.length + check.length + stuck.length };
}

export const workCount = (board: Board | null) => cardCount(board ? workSummary(board).waiting : 0, SAY().one, SAY().many);

/** The one line of the card ("21 waiting for the team · 2 in progress"), and its summary while closed, beside `count`. */
export function workMeta(board: Board | null, count?: CardCount): string {
  if (!board) return "";
  const w = workSummary(board);
  const t = SAY();
  return [w.waiting && countedWords(w.waiting, t.waiting, count), w.doing.length && t.inProgress(w.doing.length)].filter(Boolean).join(" · ") || t.queued;
}

const TONE_ICON = { warning: AlertTriangle, danger: Ban } as const;

/** One row of a part: a task (its title, 2 lines at most) and one line on who has it, why it stands still or when it ended. */
interface Row { key: string; step: Step; reason: string; tone?: keyof typeof TONE_ICON; live?: boolean; topic?: Topic }

/** Why a task waits to be checked. Only one in the "Needs you" list (`his`) is the owner's to look at. */
function checkRow(s: Step, his: boolean): Row {
  const t = SAY();
  const said = t.finished(who(s.owner));
  if (his) return { key: s.id, step: s, tone: "warning", reason: t.see(said) }; // the row opens the task, where the result is
  // The ticker's flag on a Review task that did not close for hours (merge not detected, unverified, …).
  return { key: s.id, step: s, reason: s.why?.startsWith(`${STUCK_WHY}:`) ? `${said}. ${taskWhy(s.why)}.` : t.checks(said) };
}

/** One task row, a link to the Tasks tab. `live`: the working picture (in progress). */
function WorkRow({ step, reason, tone, live = false, topic, onAsk }: Omit<Row, "key"> & { onAsk?: () => void }) {
  const taskHref = useTaskHref();
  const Icon = tone && TONE_ICON[tone];
  const title = stripTaskId(step.text);
  return (
    <li className="flex min-w-0 items-center gap-1 pr-2">
      <a href={taskHref(step.id)} className={cn("flex min-h-8 min-w-0 flex-1 flex-col gap-0.5 rounded-md px-2 py-1 text-sm hover:bg-accent max-sm:min-h-11", FOCUS)}>
        <span title={title} className="line-clamp-2 min-w-0 break-words">{title}</span>
        {topic && <TopicTag topic={topic} hidePaths={undefined} className="text-xs" dotOnly={rowName(title, topic.name) === title} />}
        <span className={cn("flex min-w-0 items-center gap-1 text-xs", tone ? TONE_CLASSES[tone].text : "text-muted-foreground")}>
          {Icon && <Icon aria-hidden className="size-3.5 shrink-0 self-start" />}
          {live && <><ActMark act="think" size={12} /><span className="sr-only">{SAY().live}</span></>}
          <span title={reason} className={cn("min-w-0", tone ? "line-clamp-2 break-words" : "truncate")}>{reason}</span>
        </span>
      </a>
      <AskTask step={step} onAsk={onAsk} />
    </li>
  );
}

/** "Done 3h ago", "Cancelled 2d ago", or just the word when the time is unknown. */
export const endedLine = (d: Pick<DoneRow, "cancelled" | "at">, now: number) => {
  const t = SAY();
  const word = d.cancelled ? t.cancelled : t.done;
  return d.at == null ? word : t.ended(word, Math.max(0, now - d.at));
};

/** A capped list of rows with "Show more (N left)" under it. */
function RowList({ label, rows, onAsk }: { label: string; rows: Row[]; onAsk?: () => void }) {
  const list = useShowMore(rows, { initial: PART_TOP, step: SHOW_MORE_WIDGET });
  return (
    <>
      <ul aria-label={label} className="-mx-2 flex min-w-0 flex-col">{list.visible.map(({ key, ...r }) => <WorkRow key={key} {...r} onAsk={onAsk} />)}</ul>
      <ShowMore left={list.left} onMore={list.more} className="-mx-2" />
    </>
  );
}

/** The Tasks `status` filter each part's "See all work" link opens. */
export const WORK_STATUSES: Record<WorkPart, string> = { next: "todo", check: "review", stuck: "blocked", doing: "in_progress", done: "done,cancelled" };
const CHIP = "inline-flex h-7 items-center rounded-full border px-2.5 text-xs tabular-nums max-sm:min-h-11 motion-safe:transition-colors";

/** The part open before he chose one: the first that has rows. */
const firstPart = (w: ReturnType<typeof workSummary>): WorkPart | null => WORK_PARTS.find((id) => w[id].length > 0) ?? null;

/** Work: one line on the team's queue, then its parts as buttons that wrap (none is ever cut off); the open one lists its tasks. */
export function WorkBody({ board, onAsk }: { board: Board | null; onOpenBoard?: () => void; onAsk?: () => void }) {
  const [chosen, setPart] = useState(loadWorkPart);
  const tasksLink = useTasksLink();
  const his = finishedIds(useNeeds().view);
  const w = board && workSummary(board);
  const part = chosen === undefined ? w && firstPart(w) : chosen;
  const fetched = useDoneTasks(part === "done" ? board?.managerId : undefined, `${w?.done.length ?? 0}`);
  const t = SAY();
  if (!w) return <p className="text-xs text-muted-foreground">{t.none}</p>;
  const now = Date.now();
  const done: DoneRow[] = fetched.rows ?? w.done.map((s) => ({ id: s.id, title: s.text, cancelled: false, at: null }));
  const rows: Record<WorkPart, Row[]> = {
    next: w.next.map((s) => ({ key: s.id, step: s, reason: t.upNext(who(s.owner)) })),
    check: w.check.map((s) => checkRow(s, his.has(s.id))),
    stuck: w.stuck.map((s) => ({ key: s.id, step: s, tone: "danger", reason: t.stuck(s.why ? taskWhy(s.why) : undefined) })),
    doing: w.doing.map((s) => ({ key: s.id, step: s, live: true, reason: t.working(who(s.owner)) })),
    done: done.map((d) => ({ key: d.id, step: { id: d.id, text: d.title, state: "done" }, reason: endedLine(d, now) })),
  };
  const tagged = (list: Row[]) => list.map((r) => ({ ...r, topic: topicOfStep(board?.topics, r.step.id) }));
  const toggle =(id: WorkPart) => { const next = part === id ? null : id; setPart(next); saveWorkPart(next); };
  // A part that ran empty closes by itself; Done is always there to look back.
  const parts = WORK_PARTS.filter((id) => id === "done" || rows[id].length > 0);
  const open = parts.find((id) => id === part);
  return (
    <>
      <p className="text-sm">{workMeta(board)}</p>
      <div role="group" aria-label={t.group} className="flex flex-wrap gap-1.5">
        {parts.map((id) => (
          <button key={id} type="button" aria-expanded={id === part} onClick={() => toggle(id)} className={cn(CHIP, FOCUS, id === part ? "border-foreground bg-accent font-medium" : "hover:bg-accent")}>
            {id === "done" ? t.parts[id] : `${rows[id].length} ${t.parts[id]}`}
          </button>
        ))}
      </div>
      {open && (rows[open].length ? <RowList key={open} label={t.parts[open]} rows={tagged(rows[open])} onAsk={onAsk} />
        : <p className="text-xs text-muted-foreground">{fetched.error ? t.failed(fetched.error) : t.nothing}</p>)}
      {open && <a href={tasksLink({ status: WORK_STATUSES[open] })} className={`flex min-h-8 items-center justify-center rounded-md border text-sm hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>{t.all}</a>}
    </>
  );
}
