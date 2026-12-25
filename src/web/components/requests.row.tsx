import { useId } from "react";
import { CalendarClock, CircleAlert, CircleCheck, CircleSlash, Eye, Hourglass, Loader, MessageCircleWarning, Pause, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Journey } from "../../board/journey.types.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { RequestActions, type Notice } from "@/components/requests.actions.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { SmartRow } from "@/components/smart.row.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { sentenceOf, stillOf, type Sentence } from "@/lib/requests.smart.ts";
import { askedText, fullDate, REQUEST_WORDS, sentenceText, spanText } from "@/lib/requests.words.ts";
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
  return (
    <li className="flex min-w-0 flex-col border-t first:border-t-0">
      <SmartRow
        name={name}
        sub={row.place?.name}
        sentence={{ text: taskText(sentenceText(row, kind), ctx.hidePaths), tone, Icon }}
        still={still && {
          at: still.since, full: fullDate(still.since),
          ...(still.kind === "took"
            ? { text: t.took(spanText(still.ms)), label: t.tookLabel(spanText(still.ms)), tone: "neutral" as const }
            : { text: spanText(still.ms), label: t.stillFor(spanText(still.ms)), tone: still.tone }),
        }}
        progress={row.total > 1 ? { done: row.done, total: row.total, text: left ? `${t.stepsOf(row.done, row.total)} · ${left}` : t.stepsOf(row.done, row.total) } : undefined}
        asked={{ at: row.askedAt, text: askedText(row.askedAt, ctx.now), full: fullDate(row.askedAt) }}
        toggle={filed ? { expanded: opened, controls: detailsId, onClick: () => ctx.onOpenRow(opened ? null : at) } : undefined}
        actions={filed && ctx.tell && <RequestActions name={name} project={ctx.project} row={row} now={ctx.now} tell={ctx.tell} onAsk={onAsk} />}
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
