import { useEffect, useState } from "react";
import type { LedgerResult, LedgerRow } from "../../browser/browser.ledger.ts";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";

/** Where a thumbnail is served (src/server/browser.history.api.ts). */
export const thumbUrl = (session: string, name: string) => `/api/browser/history/${encodeURIComponent(session)}/thumbs/${encodeURIComponent(name)}`;

const RESULT_TEXT: Record<LedgerResult, string> = { ok: "ok", error: "error", denied: "refused" };
const RESULT_VARIANT: Record<LedgerResult, "secondary" | "destructive" | "outline"> = { ok: "secondary", error: "destructive", denied: "outline" };

/** HH:MM:SS of an epoch ms in the viewer's zone. */
export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour12: false });

/** The blob link of a thumbnail (null until it is fetched, or when it cannot be). The route needs the dashboard token, which an <img> cannot send; the link is freed on unmount. */
export function useThumbSrc(url: string): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    void (async () => {
      const token = (getSession() ?? (await loadSession())).token;
      const res = await fetch(url, { headers: token ? { "X-CM-Token": token } : {} });
      if (!res.ok || !live) return;
      made = URL.createObjectURL(await res.blob());
      setSrc(made);
    })().catch(() => { /* no picture: the grey box stays, the row still reads */ });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [url]);
  return src;
}

/** A thumbnail; until it arrives, or when it cannot be fetched, a grey box stands in. */
export function Thumb({ url, alt }: { url: string; alt: string }) {
  const src = useThumbSrc(url);
  return src
    ?<a href={src} target="_blank" rel="noreferrer" className="shrink-0"><img src={src} alt={alt} className="h-14 w-24 rounded border object-cover object-top" /></a>
    : <SkeletonBar className="h-14 w-24 shrink-0 border" />;
}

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
        <Thumb url={thumbUrl(row.session, row.thumb)} alt={`${row.target || "Page"} after ${row.verb}`} />
      )}
    </li>
  );
}

/** A session's actions, oldest first, as the log with its thumbnails. */
export function HistoryTimeline({ rows }: { rows: readonly LedgerRow[] }) {
  return <ol aria-label="Timeline" className="flex flex-col divide-y">{rows.map((r) => <TimelineRow key={`${r.ts}-${r.verb}`} row={r} />)}</ol>;
}
