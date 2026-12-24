import { Ellipsis, Puzzle } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { AGENT_TABS, type AgentTab } from "@/lib/agents.owner.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    sections: "Agent sections", more: "More ways to add agents", market: "Browse market", hire: "Hire from a plugin",
  },
  {
    sections: "Bagian agent", more: "Cara lain menambah agent", market: "Lihat market", hire: "Rekrut dari plugin",
  },
);

interface Props {
  tab: AgentTab;
  params: URLSearchParams;
  /** Agents per tab; undefined while loading. */
  counts?: Partial<Record<AgentTab, number>>;
}

/** Tab links of the Agents page. A tab starts with its own filters; the time range and the comparison stay. */
export function AgentsTabs({ tab, params, counts }: Props) {
  const keep = { range: params.get("range") ?? undefined, compare: params.get("compare") ?? undefined };
  const say = SAY();
  return (
    <nav aria-label={say.sections} className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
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

const MENU_ITEM = "flex min-h-11 items-center gap-2 rounded-sm px-2 text-sm outline-hidden hover:bg-accent focus-visible:bg-accent";

/** Phones only: the secondary header actions (market, plugin hire) in one "⋯" menu, so "New agent" stays on one row. */
export function AgentsMoreMenu({ hireHref }: { hireHref: string }) {
  const say = SAY();
  return (
    <span className="sm:hidden">
      <Popover label={say.more} align="end" trigger={(t) => (
        <button type="button" {...t} aria-label={say.more} className="inline-flex size-11 items-center justify-center rounded-md border outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
          <Ellipsis aria-hidden className="size-4" />
        </button>
      )}>
        <div role="menu" aria-label={say.more} className="flex flex-col p-1">
          <a role="menuitem" href="#/market" className={MENU_ITEM}><NAV_ICON.market aria-hidden className="size-4" />{say.market}</a>
          <a role="menuitem" href={hireHref} className={MENU_ITEM}><Puzzle aria-hidden className="size-4" />{say.hire}</a>
        </div>
      </Popover>
    </span>
  );
}
