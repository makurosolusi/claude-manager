import { createContext, useContext } from "react";
import { Ban, CalendarClock, Check, CircleAlert, ClockAlert, Eye, Hammer, Hourglass, Inbox, MessageCircleWarning, Pause, SearchCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Journey } from "../../board/journey.types.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { CENTRAL_NEEDS_ID } from "@/components/central.today.tsx";
import { needSpot } from "@/components/needs.row.tsx";
import { RequestActions, type NobodyAct, type Notice } from "@/components/requests.actions.tsx";
import { RequestThumb } from "@/components/requests.picture.tsx";
import { dockCardDomId } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { discussRow } from "@/lib/chat.matter.ts";
import { cn } from "@/lib/cn.ts";
import { spotlight } from "@/lib/spotlight.ts";
import { SmartRow } from "@/components/smart.row.tsx";
import type { StateMotion } from "@/components/state.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { mainAction, rowSentence, saidOf, sectionOf, stillOf, type RowSentence } from "@/lib/requests.smart.ts";
import { taskVerdict } from "@/lib/tasks.verdict.ts";
import type { Task } from "../../tasks/tasks.types.ts";
import { addedText, askedText, fullDate, REQUEST_WORDS, sentenceText, spanText } from "@/lib/requests.words.ts";
import { etaText, rowName } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** The request whose window is open. */
export interface Opened {
  key: string;
  /** The list he came from, as it stood then: Previous and Next walk it while its rows move. */
  keys: readonly string[];
  /** Asking what is not right yet; undefined: only when something typed there waits. */
  ask?: boolean;
}

/** What every row needs from its list. `onAsk` absent (read-only): no Ask. */
export interface RowContext {
  hidePaths: boolean | undefined;
  now: number;
  onAsk?: () => void;
  /** Where Ask leads differs per row (the all-projects page); replaces `onAsk`. Undefined for a row: no Ask on it. */
  askFor?: (row: RequestRow) => (() => void) | undefined;
  project: string;
  /** Shows the line after a decision; absent (read-only): no decisions. */
  tell?: (n: Notice) => void;
  open: (opened: Opened) => void;
  /** The board's requests, for the time still left; absent where the board is not read. */
  journeys?: readonly Journey[];
  /** The rows are from before a reload: their buttons stay where they are and wait for the read. */
  stale?: boolean;
  /** Task id to the key of the "Needs you" item on the same screen that lists it: such a row leaves the buttons there. */
  listed?: ReadonlyMap<number, string>;
}

/** Shows the item's row in "Needs you", opening the card around it. A row on another page of the list is not drawn: then the list. */
function showAbove(key: string): void {
  const spot = needSpot(key);
  const list = document.getElementById(CENTRAL_NEEDS_ID) ? CENTRAL_NEEDS_ID : dockCardDomId("needs");
  void spotlight(document.querySelector(`[data-spot="${spot}"]`) ? spot : list);
}

/** The keys of the rows that have a window: a message not filed yet has none. */
export const keysOf = (rows: readonly (RequestRow | null)[]): string[] => rows.flatMap((r) => (r && r.id !== null ? [r.key] : []));

/** Tone, icon and motion of each state; the tone is that of the filter the row is counted under. */
export const SENTENCE: Record<RowSentence, [ToneKey, LucideIcon, StateMotion?]> = {
  waiting: ["warning", MessageCircleWarning, "nudge"], stuck: ["danger", TriangleAlert], working: ["info", Hammer, "work"], still: ["danger", ClockAlert],
  checking: ["success", Eye], reviewing: ["info", SearchCheck], turn: ["neutral", Hourglass], paused: ["neutral", Pause], later: ["neutral", CalendarClock],
  kept: ["neutral", CalendarClock], done: ["success", Check], cancelled: ["neutral", Ban], received: ["neutral", Inbox],
};

/** The button for a request nobody was told about, where the page can tell there is one to offer. */
export const StartManager = createContext<((row: RequestRow) => NobodyAct | undefined) | undefined>(undefined);

/** "Nobody was told", in the Tasks page's words; null when someone has the request or it is not waiting. */
function nobodyText(row: RequestRow, kind: RowSentence, now: number): string | null {
  if (kind !== "turn" || row.id === null || row.managerId !== null || (row.status !== "todo" && row.status !== "in_progress")) return null;
  const task = { status: row.status, managerId: null, project: "", updatedAt: row.updatedAt } as Task;
  return taskVerdict({ task, history: [], runs: [] }, undefined, now).title;
}

/** What the row and its window both say of a request. */
export function rowFacts(row: RequestRow, now: number, hidePaths: boolean | undefined, journeys?: readonly Journey[]) {
  const t = REQUEST_WORDS();
  const kind = rowSentence(row, now);
  const [look, Icon, motion] = SENTENCE[kind];
  // A row paused for days is counted as lying, so its colour says so too.
  const tone = sectionOf(row, now) === "lying" ? "danger" : look;
  const nobody = nobodyText(row, kind, now);
  const left = row.state === "working" ? etaText(journeys?.find((j) => j.requestId === row.id)?.eta ?? null) : null;
  const wishes = row.state === "done" || row.state === "cancelled" ? undefined : row.wishes;
  const timed = (fact: string) => (left ? `${fact} · ${left}` : fact);
  const steps = !wishes && row.total > 1 ? timed(t.stepsOf(row.done, row.total)) : undefined;
  return {
    name: taskText(rowName(row.title, row.label ?? undefined), hidePaths),
    nobody,
    sentence: nobody ? { text: nobody, tone: "warning" as const, Icon: CircleAlert } : { text: taskText(sentenceText(row, kind), hidePaths), tone, Icon, motion },
    still: stillOf(row, now),
    steps,
    // What he asked for says more than the team's steps, so `steps` is left out beside it.
    progress: wishes ? { ...wishes, text: timed(t.doneOf(wishes.done, wishes.total)) } : steps ? { done: row.done, total: row.total, text: steps } : undefined,
  };
}

/** One request; a click opens its window. A message not filed yet has none. `keys`: the list it stands in. */
export function Row({ row, keys, ctx }: { row: RequestRow; keys: readonly string[]; ctx: RowContext }) {
  const t = REQUEST_WORDS();
  const filed = row.id !== null;
  const { name, nobody, sentence, still, progress } = rowFacts(row, ctx.now, ctx.hidePaths, ctx.journeys);
  const onAsk = ctx.askFor ? ctx.askFor(row) : ctx.onAsk;
  const startFor = useContext(StartManager);
  const start = nobody ? startFor?.(row) : undefined;
  const main = mainAction(row, ctx.now);
  const above = ctx.listed && [row.id, row.step?.id].map((id) => (id == null ? undefined : ctx.listed!.get(id))).find(Boolean);
  const said = saidOf(row);
  const added = said > row.askedAt;
  // A still-time that only repeats the age in "Asked … ago" stays in the label and title.
  const twice = !added && still?.kind === "still" && spanText(still.ms) === spanText(ctx.now - row.askedAt);
  return (
    <li data-row={row.key} className={"flex min-w-0 flex-col"}>
      <SmartRow
        name={name}
        sub={row.place?.name}
        // Listed above: the badge stays, and the state line is the link below.
        sentence={above ? { ...sentence, text: "" } : sentence}
        still={still && {
          at: still.since, full: twice ? `${t.stillFor(spanText(still.ms))} · ${fullDate(still.since)}` : fullDate(still.since),
          ...(still.kind === "took"
            ? { text: t.took(spanText(still.ms)), label: t.tookLabel(spanText(still.ms)), tone: "neutral" as const }
            : { text: twice ? "" : spanText(still.ms), label: t.stillFor(spanText(still.ms)), tone: still.tone }),
        }}
        progress={progress}
        asked={added
          ? { at: said, text: addedText(row.askedAt, said, ctx.now), full: `${t.addedAt(fullDate(said))} · ${t.askedAt(fullDate(row.askedAt))}`, wraps: true }
          : { at: row.askedAt, text: askedText(row.askedAt, ctx.now), full: fullDate(row.askedAt) }}
        onOpen={filed ? () => ctx.open({ key: row.key, keys }) : undefined}
        media={row.pictures && <RequestThumb pictures={row.pictures} name={name} />}
        oneLine
        // A row with nothing to press keeps the same room, so the time columns line up.
        actions={above
          ? <button type="button" onClick={() => showAbove(above)} className={cn(TAP, "cursor-pointer rounded-sm text-left text-xs text-primary hover:underline", FOCUS)}>{t.seeAbove}</button>
          : ctx.tell && (filed ? <RequestActions name={name} project={ctx.project} row={row} now={ctx.now} tell={ctx.tell} onAsk={onAsk} onAgain={onAsk && (!ctx.askFor || row.chatOpen) ? () => discussRow(row.id!, row.title, onAsk) : undefined} onReopen={() => ctx.open({ key: row.key, keys, ask: true })} start={start} fold /> : <span />)}
        lone={!above && filed && !!ctx.tell && !onAsk && !start && !row.step && (main === null || main === "answer")}
        stale={ctx.stale}
      />
    </li>
  );
}
