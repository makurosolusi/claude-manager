import type { Totals } from "../../server/dashboard.types.ts";
import type { AuditRow } from "../../server/policy.types.ts";
import { Activity, MessagesSquare, Wallet } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { StatStrip } from "@/components/kpi.card.tsx";
import { Panel } from "@/components/panel.tsx";
import { NOTHING_YET } from "@/components/protection.notices.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import type { ApiState } from "@/lib/api.client.ts";
import { fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { noticeText } from "@/lib/protection.text.ts";

/** Notices on Home. */
export const FEED_SIZE = 5;
const LINK = "inline-flex items-center rounded-sm text-sm underline underline-offset-4 outline-hidden max-sm:min-h-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** One feed line: the sentence, how many times in a row it happened, and the newest of them. */
export interface FeedLine { row: AuditRow; text: string; times: number }

/** Back-to-back rows that read the same collapse into one line with a count ("Max started a manager ×2"). */
export function collapseFeed(rows: readonly AuditRow[]): FeedLine[] {
  const out: FeedLine[] = [];
  for (const row of rows) {
    const text = noticeText(row);
    const prev = out.at(-1);
    if (prev && prev.text === text && prev.row.role === row.role) prev.times++;
    else out.push({ row, text, times: 1 });
  }
  return out;
}

/** The newest notices with the face of who did it; looking here does not read them (only Logs does). */
export function HomeFeed({ feed }: { feed: Pick<ApiState<{ items: AuditRow[] }>, "data" | "error"> }) {
  const items = feed.data && collapseFeed(feed.data.items.slice(0, FEED_SIZE));
  return (
    <Panel title="What happened" action={<a href={hashHref("/logs")} className={LINK}>See all</a>}>
      {!items && (feed.error ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load what happened. {feed.error.message}</p> : <p role="status" className="text-sm text-muted-foreground">Loading…</p>)}
      {items?.length === 0 && <p className="text-sm text-muted-foreground">{NOTHING_YET}</p>}
      {items && items.length > 0 && (
        <ul className="flex flex-col divide-y">
          {items.map(({ row: r, text, times }) => (
            <li key={r.id} className="flex items-center gap-3 py-2 text-sm first:pt-0 last:pb-0">
              <AgentAvatar role={r.role} icon={botIcon(r.role)} manager={r.role === "main"} size={24} decorative />
              <span className="min-w-0 flex-1 break-words">{text}{times > 1 && <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">×{times}</span>}</span>
              <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={r.ts} /></span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** The last 24 hours of usage as a stat strip linking to Usage; nothing until it is known. */
export function UsageStrip({ total }: { total: Totals | undefined }) {
  if (!total) return null;
  const href = hashHref("/analytics", { range: "24h" });
  return (
    <StatStrip label="Last 24 hours" items={[
      { label: "Spend (24 h)", value: `est. ${fmtUsd(total.cost_usd)}`, icon: Wallet, href, hint: "See usage" },
      { label: "Requests", value: total.requests.toLocaleString(), icon: Activity, href },
      { label: "Sessions", value: total.sessions.toLocaleString(), icon: MessagesSquare, href },
    ]} />
  );
}
