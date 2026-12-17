import type { LedgerResult, LedgerRow } from "../../browser/browser.ledger.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";

/** Where a thumbnail is served (src/server/browser.history.api.ts). */
export const thumbUrl = (session: string, name: string) => `/api/browser/history/${encodeURIComponent(session)}/thumbs/${encodeURIComponent(name)}`;

const RESULT_TEXT: Record<LedgerResult, string> = { ok: "ok", error: "error", denied: "refused" };
const RESULT_VARIANT: Record<LedgerResult, "secondary" | "destructive" | "outline"> = { ok: "secondary", error: "destructive", denied: "outline" };

/** HH:MM:SS of an epoch ms in the viewer's zone. */
export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour12: false });

/** One action: its time, verb and result, the page, and the picture taken after a navigation. */
export function TimelineRow({ row }: { row: LedgerRow }) {
  return (
    <li className="flex items-start gap-3 py-2">
      <time dateTime={new Date(row.ts).toISOString()} className="w-16 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground">{clock(row.ts)}</time>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-medium">{row.verb}</span>
          <Badge variant={RESULT_VARIANT[row.result]}>{RESULT_TEXT[row.result]}</Badge>
          {row.reason && <span className="text-xs text-muted-foreground">{row.reason}</span>}
        </div>
        {row.target && <Truncate className="text-xs text-muted-foreground">{row.target}</Truncate>}
      </div>
      {row.thumb && (
        <a href={thumbUrl(row.session, row.thumb)} target="_blank" rel="noreferrer" className="shrink-0" aria-label={`Page after ${row.verb} at ${clock(row.ts)}`}>
          <img src={thumbUrl(row.session, row.thumb)} alt={`${row.target || "Page"} after ${row.verb}`} loading="lazy" className="h-14 w-24 rounded border object-cover object-top" />
        </a>
      )}
    </li>
  );
}

/** A session's actions, oldest first, as the log with its thumbnails. */
export function HistoryTimeline({ rows }: { rows: readonly LedgerRow[] }) {
  return <ol aria-label="Timeline" className="flex flex-col divide-y">{rows.map((r) => <TimelineRow key={`${r.ts}-${r.verb}`} row={r} />)}</ol>;
}
