import { AGENT_TABS, type AgentTab } from "@/lib/agents.owner.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

interface Props {
  tab: AgentTab;
  params: URLSearchParams;
  /** Agents per tab; undefined while loading. */
  counts?: Partial<Record<AgentTab, number>>;
}

/** Tab links of the Agents page. A tab starts with its own filters; the time range and the comparison stay. */
export function AgentsTabs({ tab, params, counts }: Props) {
  const keep = { range: params.get("range") ?? undefined, compare: params.get("compare") ?? undefined };
  return (
    <nav aria-label="Agent sections" className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
      {AGENT_TABS.map((t) => (
        <a
          key={t.id} href={hashHref(AGENTS_PATH, { tab: t.id, ...keep })} aria-current={t.id === tab ? "page" : undefined}
          className={cn(
            "flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
            t.id === tab ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}{counts?.[t.id] !== undefined && <span className="ml-1.5 text-xs tabular-nums">{fmtInt(counts[t.id]!)}</span>}
        </a>
      ))}
    </nav>
  );
}
