// One task of the Tasks card as a smart row: the same places as a request's row, with its one move, Ask and "⋯".
import { Bot, CircleCheck, CircleSlash, Eye, FileText, Hourglass, Loader, NotebookText, TriangleAlert, type LucideIcon } from "lucide-react";
import type { NowRow, Step, Topic } from "../../board/board.types.ts";
import { STUCK_WHY } from "../../tasks/tasks.types.ts";
import { AskButton, CardActions, TAP, type CardMenuItem } from "@/components/card.actions.tsx";
import { once } from "@/components/requests.actions.tsx";
import { SmartRow } from "@/components/smart.row.tsx";
import { TopicTag } from "@/components/topic.tag.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { repeats } from "@/lib/requests.smart.ts";
import { stampOf, stampText } from "@/lib/stamp.ts";
import { askedText, fullDate, REQUEST_WORDS, spanText } from "@/lib/requests.words.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { taskMove, taskNumber, taskSection, taskStill, type TaskItem, type TaskMove, type TaskSection } from "@/lib/tasks.smart.ts";
import { TASK_WORDS } from "@/lib/tasks.smart.words.ts";
import { rowName } from "@/lib/workspace.journey.ts";

const LOOK: Record<TaskSection, [ToneKey, LucideIcon]> = {
  stuck: ["danger", TriangleAlert], check: ["info", Eye], doing: ["info", Loader], next: ["neutral", Hourglass], done: ["success", CircleCheck],
};

const who = (owner?: string) => (owner ? owner[0]!.toUpperCase() + owner.slice(1) : undefined);

/** "Done 11:22 AM · 3h ago", "Cancelled Dec 24, 9:00 AM", or just the word when the time is unknown. */
export const endedLine = (d: { cancelled?: boolean; at: number | null | undefined }, now: number) => {
  const t = TASK_WORDS();
  const word = d.cancelled ? t.cancelled : t.done;
  const stamp = d.at == null ? null : stampOf(new Date(d.at).toISOString(), now);
  return stamp ? `${word} ${stampText(stamp)}` : word;
};

/** Where the task comes from, on one line. An older host does not say: the request's tag, unless the title already names it. */
function originOf(step: Step, name: string, topic: Topic | undefined) {
  const t = TASK_WORDS();
  const { from } = step;
  // A topic the title already names would leave a lone dot.
  if (!from) return topic && rowName(name, topic.name) !== name ? <TopicTag topic={topic} hidePaths={undefined} /> : undefined;
  if (from.kind === "own") return undefined;
  if (from.kind === "request") return <TopicTag topic={{ name: from.title, hue: topic?.hue }} hidePaths={undefined} about={t.fromRequest} />;
  const [Icon, text] = from.kind === "plan" ? [FileText, t.fromPlan(from.title)] : from.kind === "notes" ? [NotebookText, t.fromNotes] : [Bot, t.byManager];
  return (
    <span title={text} className="flex min-w-0 items-center gap-1.5">
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{text}</span>
    </span>
  );
}

/** The one sentence. `his`: the task is in the "Needs you" list, so the result is the owner's to look at. */
function sentenceOf(item: TaskItem, his: boolean, now: number): { text: string; tone: ToneKey; Icon: LucideIcon } {
  const t = TASK_WORDS();
  const { step } = item;
  const section = taskSection(item);
  const [tone, Icon] = LOOK[section];
  const said = (text: string, as: ToneKey = tone, icon: LucideIcon = Icon) => ({ text, tone: as, Icon: icon });
  if (section === "next") return said(t.upNext(who(step.owner)));
  if (section === "doing") return said(t.working(who(step.owner)));
  if (section === "done") return item.cancelled ? said(endedLine({ cancelled: true, at: item.endedAt }, now), "neutral", CircleSlash) : said(endedLine({ at: item.endedAt }, now));
  if (section === "stuck") {
    const why = step.why ? taskWhy(step.why) : undefined;
    // A reason that only says the title again tells nothing.
    return said(t.stuck(why && !repeats(why, stripTaskId(step.text)) ? why : undefined));
  }
  const finished = t.finished(who(step.owner));
  if (his) return said(t.see(finished), "warning");
  // The ticker's flag on a Review task that did not close for hours (merge not detected, unverified, …).
  return said(step.why?.startsWith(`${STUCK_WHY}:`) ? `${finished}. ${taskWhy(step.why)}.` : t.checks(finished));
}

export interface TaskRowProps {
  item: TaskItem;
  now: number;
  his: boolean;
  topic?: Topic;
  /** The helper running it, for the time used. */
  run?: NowRow;
  onAsk?: () => void;
  /** Absent (read-only): no moves. */
  onMove?: (step: Step, move: TaskMove) => void;
  /** Sends finished work back; absent (read-only): not offered. */
  onReopen?: (step: Step) => void;
  /** The task numbers of its section, for Previous and Next in the task window. */
  walk?: string;
}

export function TaskRow({ item, now, his, topic, run, onAsk, onMove, onReopen, walk }: TaskRowProps) {
  const t = TASK_WORDS();
  const r = REQUEST_WORDS();
  const taskHref = useTaskHref();
  const { step } = item;
  const name = stripTaskId(step.text);
  const id = taskNumber(step.id);
  const href = taskHref(step.id);
  const still = taskStill(item, now);
  const used = run?.elapsedMin;
  const usual = run?.expectedMin;
  const move = taskMove(step);
  const point = id && onAsk ? () => { pickTask(id, name); onAsk(); } : undefined;
  const more: CardMenuItem[] = [];
  if (step.state === "review" && id && onReopen) more.push({ label: r.act.reopen, name: r.actOn(r.act.reopen, name), onClick: () => onReopen(step) });
  if (point || more.length > 0 || (move && onMove)) more.push({ label: t.open, name: r.actOn(t.open, name), href });
  return (
    <li data-task-walk={walk} className="flex min-w-0 flex-col border-t first:border-t-0">
      <SmartRow
        name={name}
        sub={originOf(step, name, topic)}
        sentence={sentenceOf(item, his, now)}
        still={still && {
          at: still.since, full: fullDate(still.since),
          ...(still.kind === "took"
            ? { text: r.took(spanText(still.ms)), label: r.tookLabel(spanText(still.ms)), tone: "neutral" as const }
            : { text: spanText(still.ms), label: r.stillFor(spanText(still.ms)), tone: still.tone }),
        }}
        progress={step.state === "doing" && used !== undefined && usual ? { done: Math.min(used, usual), total: usual, text: t.timeUsed(used, usual) } : undefined}
        asked={step.createdAt === undefined ? undefined : { at: step.createdAt, text: askedText(step.createdAt, now, t.made), full: fullDate(step.createdAt) }}
        href={href}
        actions={(point || more.length > 0) && (
          <CardActions
            main={move && onMove && (
              <Button type="button" size="xs" variant="outline" className={`shrink-0 ${TAP}`} aria-label={r.actOn(r.act[move.act], name)} onClick={(e) => once(e, () => onMove(step, move))}>{r.act[move.act]}</Button>
            )}
            ask={point && <AskButton label={r.askAbout(name)} title={r.ask} onClick={point} />}
            more={more}
            moreLabel={r.moreFor(name)}
          />
        )}
      />
    </li>
  );
}
