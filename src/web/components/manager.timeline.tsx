import { useState } from "react";
import { Brain, GitBranch, Scale, ShieldCheck, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { BrainHistoryLine } from "../../brain/brain.types.ts";
import type { Approval } from "../../host/approvals.ts";
import type { SessionDetail } from "../../server/dashboard.types.ts";
import { byDay, managerDecisionsQuery, TIMELINE_MAX, timelineItems, type TimelineItem, type TimelineKind } from "@/components/manager.timeline.items.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { isNotFound, useApi } from "@/lib/api.client.ts";
import { DECISIONS_PATH, type DecisionsResponse } from "@/lib/decisions.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";

const LINK = "inline-flex min-h-11 items-center text-sm underline underline-offset-4 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring lg:min-h-0";
const ICON: Record<TimelineKind, LucideIcon> = { decision: Scale, delegation: GitBranch, memory: Brain, approval: ShieldCheck };
const SAY = words(
  {
    kind: { decision: "Decision", delegation: "Delegation", memory: "Memory", approval: "Approval" },
    empty: "No activity yet. Decisions, delegations, memory changes and approvals show here as this manager works.",
    source: { decisions: "decisions", delegations: "delegations", memory: "memory changes", approvals: "older approvals" },
    failed: (names: string) => `Couldn't load ${names}. The dashboard or its host did not answer.`, retry: "Try again", loading: "Loading…", all: "See all in Logs",
  },
  {
    kind: { decision: "Keputusan", delegation: "Delegasi", memory: "Ingatan", approval: "Persetujuan" },
    empty: "Belum ada aktivitas. Keputusan, delegasi, perubahan ingatan, dan persetujuan muncul di sini selagi manager ini bekerja.",
    source: { decisions: "keputusan", delegations: "delegasi", memory: "perubahan ingatan", approvals: "persetujuan lama" },
    failed: (names) => `Tidak bisa memuat ${names}. Dashboard atau host-nya tidak menjawab.`, retry: "Coba lagi", loading: "Memuat…", all: "Lihat semua di Activity",
  },
);

/** The entries, grouped by day, newest first. */
export function TimelineList({ items }: { items: readonly TimelineItem[] }) {
  const now = useNow();
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{SAY().empty}</p>;
  return (
    <>
      {byDay(items, now).map((d) => (
        <section key={d.key} aria-label={d.label}>
          <h3 className="text-xs font-semibold text-muted-foreground">{d.label}</h3>
          <ol className="flex flex-col divide-y">
            {d.items.map((i) => {
              const Icon = ICON[i.kind];
              const kind = SAY().kind[i.kind];
              return (
                <li key={i.id} className="flex min-w-0 flex-col gap-0.5 py-2">
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"><Icon aria-hidden className="size-3.5" />{kind}<RelativeTime iso={i.at} clock /></span>
                  <span className="text-sm break-words">{i.title}</span>
                  {i.text && <span className="text-xs break-words text-muted-foreground">{i.text}</span>}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </>
  );
}

interface Props {
  managerId: string;
  brainKey?: string;
  /** Approvals the page heard live; the history call has the older ones. */
  approvals: readonly Approval[];
  deviceNames: Record<string, string>;
  /** Changes when the session did something new: refetches. */
  tick: number;
}

/** Timeline tab. A source that fails says so; the others still show. */
export function TimelinePanel({ managerId, brainKey, approvals, deviceNames, tick }: Props) {
  const [retry, setRetry] = useState(0);
  const n = tick + retry;
  const decisions = useApi<DecisionsResponse>(DECISIONS_PATH, managerDecisionsQuery(managerId), n);
  const session = useApi<SessionDetail>(`/api/sessions/${encodeURIComponent(managerId)}`, {}, n);
  const brain = useApi<{ items?: BrainHistoryLine[] }>(brainKey ? `/api/brain/${encodeURIComponent(brainKey)}/history` : null, { limit: TIMELINE_MAX }, n);
  // With the host down these answer 200 without `items`.
  const past = useApi<{ items?: Approval[] }>("/api/approvals/history", {}, n);
  const t = SAY();
  const failed = [
    decisions.error && t.source.decisions,
    session.error && !isNotFound(session.error) && t.source.delegations, // 404: no request synced for this session yet
    (brain.error || (brain.data && !brain.data.items)) && !isNotFound(brain.error) && t.source.memory,
    (past.error || (past.data && !past.data.items)) && t.source.approvals,
  ].filter(Boolean);
  const items = timelineItems({ managerId, decisions: decisions.data?.items, agents: session.data?.agents, history: brain.data?.items, approvals: [...(past.data?.items ?? []), ...approvals], deviceNames });
  const loading = decisions.loading || session.loading || brain.loading || past.loading;
  return (
    <div className="flex flex-col gap-4 p-4">
      {failed.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          <span className="min-w-0 flex-1">{t.failed(failed.join(", "))}</span>
          <Button size="sm" variant="outline" className="max-lg:min-h-11" onClick={() => setRetry(retry + 1)}>{t.retry}</Button>
        </div>
      )}
      {loading && items.length === 0 ? <p role="status" className="text-sm text-muted-foreground">{t.loading}</p> : <TimelineList items={items} />}
      <a className={LINK} href={hashHref("/logs", { source: "decisions" })}>{t.all}</a>
    </div>
  );
}
