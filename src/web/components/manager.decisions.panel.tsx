import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { useApi } from "@/lib/api.client.ts";
import { DECISION_BADGE, DECISIONS_PATH, type DecisionRecord, type DecisionsResponse } from "@/lib/decisions.client.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** How many of the manager's latest decisions the tab shows. */
export const DECISIONS_LIMIT = 20;
const LINK = "text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:flex max-sm:min-h-11 max-sm:items-center";

/** Query of `GET /api/decisions` for one manager: only its decisions, newest first. */
export const managerDecisionsQuery = (managerId: string) => ({ manager: managerId, limit: DECISIONS_LIMIT });

/** The list: relative time, decision badge, summary and reason; the empty state when there are none. */
export function DecisionsList({ items }: { items: readonly DecisionRecord[] }) {
  return (
    <div className="flex flex-col gap-3 p-4">
      {items.length === 0 ? <p className="text-sm text-muted-foreground">No decisions by this manager yet.</p> : (
        <ul className="flex flex-col divide-y">
          {items.map((r) => {
            const b = DECISION_BADGE[r.decision];
            return (
              <li key={r.id} className="flex min-w-0 flex-col gap-1 py-2 first:pt-0">
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
                  <RelativeTime iso={r.at} />
                  <span className="truncate">{r.worker}</span>
                </span>
                {r.summary && <span className="text-sm break-words">{r.summary}</span>}
                <span className="text-xs break-words text-muted-foreground">{r.reason}</span>
              </li>
            );
          })}
        </ul>
      )}
      <a className={LINK} href={hashHref("/policy", { view: "advanced" })}>See all on the Protection page</a>
    </div>
  );
}

/** Decisions tab: this manager's latest decisions. */
export function DecisionsPanel({ managerId }: { managerId: string }) {
  const { data, error } = useApi<DecisionsResponse>(DECISIONS_PATH, managerDecisionsQuery(managerId));
  if (error) return <p role="alert" className="p-4 text-sm text-tone-danger-fg">Couldn't load decisions. {error.message}</p>;
  return data ? <DecisionsList items={data.items} /> : <p className="p-4 text-sm text-muted-foreground">Loading decisions…</p>;
}
