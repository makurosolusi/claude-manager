import type { Totals } from "../../server/dashboard.types.ts";
import type { AuditRow } from "../../server/policy.types.ts";
import { Panel } from "@/components/panel.tsx";
import { NOTHING_YET } from "@/components/protection.notices.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import type { ApiState } from "@/lib/api.client.ts";
import { fmtUsd, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { noticeText } from "@/lib/protection.text.ts";

/** Notices on Home. */
export const FEED_SIZE = 5;
const LINK = "inline-flex items-center rounded-sm text-sm underline underline-offset-4 outline-hidden max-sm:min-h-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The newest notices; looking here does not read them (only Activity does). */
export function HomeFeed({ feed }: { feed: Pick<ApiState<{ items: AuditRow[] }>, "data" | "error"> }) {
  const items = feed.data?.items.slice(0, FEED_SIZE);
  return (
    <Panel title="What happened" action={<a href={hashHref("/activity")} className={LINK}>See all</a>}>
      {!items && (feed.error ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load what happened. {feed.error.message}</p> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>)}
      {items?.length === 0 && <p className="text-sm text-muted-foreground">{NOTHING_YET}</p>}
      {items && items.length > 0 && (
        <ul className="flex flex-col divide-y">
          {items.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
              <span className="min-w-0 break-words">{noticeText(r)}</span>
              <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={r.ts} /></span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** One line of usage; nothing until it is known. */
export function UsageStrip({ total }: { total: Totals | undefined }) {
  if (!total) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground tabular-nums">
      <span>Last 24 hours: est. {fmtUsd(total.cost_usd)} · {plural(total.requests, "request")} · {plural(total.sessions, "session")}</span>
      <a href={hashHref("/analytics", { range: "24h" })} className={LINK}>See usage</a>
    </p>
  );
}
