import { useId } from "react";
import { ChevronRight } from "lucide-react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { RequestActions, type Notice } from "@/components/requests.actions.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { heldWord, REQUEST_TONE, REQUEST_WORDS, resultText, sayText, stateWord, turnText } from "@/lib/requests.words.ts";
import { agoText, rowName } from "@/lib/workspace.journey.ts";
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
}

/** One request: its name, state, progress and last event; its details open directly under it. A message not filed yet has none. */
export function Row({ row, list, ctx }: { row: RequestRow; list: string; ctx: RowContext }) {
  const t = REQUEST_WORDS();
  const detailsId = useId();
  const at = `${list}:${row.key}`;
  const filed = row.id !== null;
  const opened = filed && ctx.openRow === at;
  const name = taskText(rowName(row.title, row.label ?? undefined), ctx.hidePaths);
  const result = resultText(row, row.result);
  const turn = turnText(row);
  const turnShown = turn && taskText(turn, ctx.hidePaths);
  const onAsk = ctx.askFor ? ctx.askFor(row) : ctx.onAsk;
  const body = (
    <>
      {filed
        ? <ChevronRight aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", opened && "rotate-90")} />
        : <span aria-hidden className="size-4 shrink-0" />}
      {/* One column when narrow; from 40rem the name keeps the left and the rest sits at its right. */}
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 @[40rem]:flex-row @[40rem]:items-center @[40rem]:gap-3">
        <span className="flex max-w-full min-w-0 flex-col @[40rem]:flex-1">
          <span className="line-clamp-2 max-w-full text-sm font-medium break-words">{name}</span>
          {row.place && <span className="max-w-full truncate text-xs text-muted-foreground">{row.place.name}</span>}
          {result && <span className="line-clamp-1 max-w-full text-xs break-all text-muted-foreground">{t.resultLine(taskText(result, ctx.hidePaths))}</span>}
          {turnShown && <span title={turnShown} className={cn("max-w-full text-xs", row.next!.who === "owner" ? "line-clamp-5 font-medium break-words text-foreground" : "line-clamp-2 break-words text-muted-foreground")}>{turnShown}</span>}
        </span>
        <span className="flex max-w-full min-w-0 flex-col items-start gap-1 @[40rem]:w-3/5 @[40rem]:flex-row @[56rem]:w-2/5 @[40rem]:items-center @[40rem]:justify-end @[40rem]:gap-3">
          {filed && (
            <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 @[40rem]:shrink-0">
              <span className={cn("rounded border px-1.5 text-[11px] leading-5", TONE_CLASSES[REQUEST_TONE[row.state]].badge)}>{row.state === "later" && row.decision?.until ? heldWord(row.decision.until) : stateWord(row)}</span>
              {row.decision && (row.state === "later" || row.state === "kept" || row.state === "cancelled") && <span className="text-xs text-muted-foreground">{t.by[row.decision.by]}</span>}
              {row.total > 1 && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${Math.round((row.done / row.total) * 100)}%` }} /></span>
                  {t.stepsOf(row.done, row.total)}
                </span>
              )}
            </span>
          )}
          {!filed && <span className="text-xs text-muted-foreground">{stateWord(row)} · {agoText(row.askedAt, ctx.now)}</span>}
          {row.last && <span className="line-clamp-1 max-w-full min-w-0 text-xs break-all text-muted-foreground">{taskText(sayText(row.last, row.closedAt === null), ctx.hidePaths)} · {agoText(row.last.at, ctx.now)}</span>}
        </span>
      </span>
    </>
  );
  const box = "flex min-h-11 min-w-0 flex-1 items-start gap-2 rounded-md px-1 py-1.5 text-left";
  return (
    <li className="flex min-w-0 flex-col border-t first:border-t-0">
      {/* The buttons take their own line until the list is wide, so changing them never moves the name. */}
      <div className="flex min-w-0 flex-col @[56rem]:flex-row @[56rem]:items-center @[56rem]:gap-x-2">
        {filed
          ? <button type="button" aria-expanded={opened} aria-controls={detailsId} onClick={() => ctx.onOpenRow(opened ? null : at)} className={cn(box, "cursor-pointer hover:bg-surface-hover", FOCUS)}>{body}</button>
          : <div className={box}>{body}</div>}
        {filed && (onAsk || ctx.tell) && (
          <div className="flex min-w-0 items-center justify-end gap-1.5 px-1 pb-1.5 @[56rem]:w-72 @[56rem]:shrink-0 @[56rem]:pb-0">
            {ctx.tell && <RequestActions name={name} project={ctx.project} row={row} tell={ctx.tell} onAsk={onAsk} />}
            {onAsk && <Button type="button" size="xs" variant="outline" className="shrink-0 max-sm:h-11 max-sm:min-w-11" aria-label={t.askAbout(name)} onClick={() => { pickTask(row.id!, row.title); onAsk(); }}>{t.ask}</Button>}
          </div>
        )}
      </div>
      {filed && (
        <div id={detailsId} hidden={!opened} className="min-w-0 rounded-md border">
          {opened && <RequestDetails row={row} hidePaths={ctx.hidePaths} now={ctx.now} project={ctx.project} tell={ctx.tell} />}
        </div>
      )}
    </li>
  );
}
