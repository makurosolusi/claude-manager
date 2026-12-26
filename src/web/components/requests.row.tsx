import { createContext, useContext, useId } from "react";
import { CalendarClock, CircleAlert, CircleCheck, CircleSlash, Eye, Hourglass, Loader, MessageCircleWarning, Pause, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Journey } from "../../board/journey.types.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { RequestActions, type NobodyAct, type Notice } from "@/components/requests.actions.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { SmartRow } from "@/components/smart.row.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { mainAction, saidOf, sentenceOf, stillOf, type Sentence } from "@/lib/requests.smart.ts";
import { taskVerdict } from "@/lib/tasks.verdict.ts";
import type { Task } from "../../tasks/tasks.types.ts";
import { addedText, askedText, fullDate, REQUEST_WORDS, sentenceText, spanText } from "@/lib/requests.words.ts";
import { etaText, rowName } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";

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
  /** The one open row, as `list:key`. */
  openRow: string | null;
  onOpenRow: (row: string | null) => void;
  /** The board's requests, for the time still left; absent where the board is not read. */
  journeys?: readonly Journey[];
}

const SENTENCE: Record<Sentence, [ToneKey, LucideIcon]> = {
  waiting: ["warning", MessageCircleWarning], stuck: ["danger", TriangleAlert], working: ["info", Loader], still: ["warning", CircleAlert],
  checking: ["info", Eye], turn: ["neutral", Hourglass], paused: ["neutral", Pause], later: ["neutral", CalendarClock],
  kept: ["neutral", CalendarClock], done: ["success", CircleCheck], cancelled: ["neutral", CircleSlash],
};

/** The button for a request nobody was told about, where the page can tell there is one to offer. */
export const StartManager = createContext<((row: RequestRow) => NobodyAct | undefined) | undefined>(undefined);

/** "Nobody was told", in the Tasks page's words; null when someone has the request or it is not waiting. */
function nobodyText(row: RequestRow, kind: Sentence, now: number): string | null {
  if (kind !== "turn" || row.id === null || row.managerId !== null || (row.status !== "todo" && row.status !== "in_progress")) return null;
  const task = { status: row.status, managerId: null, project: "", updatedAt: row.updatedAt } as Task;
  return taskVerdict({ task, history: [], runs: [] }, undefined, now).title;
}

/** One request; its details open directly under it. A message not filed yet has none. */
export function Row({ row, list, ctx }: { row: RequestRow; list: string; ctx: RowContext }) {
  const t = REQUEST_WORDS();
  const detailsId = useId();
  const at = `${list}:${row.key}`;
  const filed = row.id !== null;
  const opened = filed && ctx.openRow === at;
  const name = taskText(rowName(row.title, row.label ?? undefined), ctx.hidePaths);
  const kind = sentenceOf(row, ctx.now);
  const [tone, Icon] = SENTENCE[kind];
  const still = stillOf(row, ctx.now);
  const left = row.state === "working" ? etaText(ctx.journeys?.find((j) => j.requestId === row.id)?.eta ?? null) : null;
  const onAsk = ctx.askFor ? ctx.askFor(row) : ctx.onAsk;
  const nobody = nobodyText(row, kind, ctx.now);
  const startFor = useContext(StartManager);
  const start = nobody ? startFor?.(row) : undefined;
  const main = mainAction(row, ctx.now);
  const said = saidOf(row);
  const added = said > row.askedAt;
  // A still-time that only repeats the age in "Asked … ago" stays in the label and title.
  const twice = !added && still?.kind === "still" && spanText(still.ms) === spanText(ctx.now - row.askedAt);
  return (
    <li className="flex min-w-0 flex-col border-t first:border-t-0">
      <SmartRow
        name={name}
        sub={row.place?.name}
        sentence={nobody ? { text: nobody, tone: "warning", Icon: CircleAlert } : { text: taskText(sentenceText(row, kind), ctx.hidePaths), tone, Icon }}
        still={still && {
          at: still.since, full: twice ? `${t.stillFor(spanText(still.ms))} · ${fullDate(still.since)}` : fullDate(still.since),
          ...(still.kind === "took"
            ? { text: t.took(spanText(still.ms)), label: t.tookLabel(spanText(still.ms)), tone: "neutral" as const }
            : { text: twice ? "" : spanText(still.ms), label: t.stillFor(spanText(still.ms)), tone: still.tone }),
        }}
        progress={row.total > 1 ? { done: row.done, total: row.total, text: left ? `${t.stepsOf(row.done, row.total)} · ${left}` : t.stepsOf(row.done, row.total) } : undefined}
        asked={added
          ? { at: said, text: addedText(row.askedAt, said, ctx.now), full: `${t.addedAt(fullDate(said))} · ${t.askedAt(fullDate(row.askedAt))}`, wraps: true }
          : { at: row.askedAt, text: askedText(row.askedAt, ctx.now), full: fullDate(row.askedAt) }}
        toggle={filed ? { expanded: opened, controls: detailsId, onClick: () => ctx.onOpenRow(opened ? null : at) } : undefined}
        // A row with nothing to press keeps the same room, so the time columns line up.
        actions={ctx.tell && (filed ? <RequestActions name={name} project={ctx.project} row={row} now={ctx.now} tell={ctx.tell} onAsk={onAsk} start={start} /> : <span />)}
        lone={filed && !!ctx.tell && !onAsk && !start && (main === null || main === "answer")}
      />
      {filed && (
        <div id={detailsId} hidden={!opened} className="min-w-0 rounded-md border">
          {opened && (
            <>
              <p className="px-3 pt-2 text-xs text-muted-foreground"><time dateTime={new Date(row.askedAt).toISOString()}>{t.askedAt(fullDate(row.askedAt))}</time></p>
              <RequestDetails row={row} hidePaths={ctx.hidePaths} now={ctx.now} project={ctx.project} tell={ctx.tell} />
            </>
          )}
        </div>
      )}
    </li>
  );
}
