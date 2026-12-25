import { FacetFilter, type FacetDef } from "@/components/facet.filter.tsx";
import { REACH_LOOK } from "@/components/tools.chips.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { ToolRow } from "../../tools/tools.types.ts";
import { ShieldCheck, Sparkles, Wrench, CircleDashed, Package, TriangleAlert, type LucideIcon } from "lucide-react";
import { botLabel } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { isFiltering, shortDate, toolStats, type ToolFilter, type ToolShow, type UseMap } from "@/lib/tools.view.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

interface Props {
  rows: ToolRow[];
  use: UseMap;
  /** Start of the recording; null when nothing is recorded, undefined while use is not known. */
  since: string | null | undefined;
  useFailed: boolean;
  onRetryUse: () => void;
  filter: ToolFilter;
  onFilter: (patch: Partial<ToolFilter>) => void;
}

const TILES: { show: ToolShow; key: "all" | "fresh" | "unused" | "risky"; icon: LucideIcon }[] = [
  { show: "", key: "all", icon: Wrench }, { show: "new", key: "fresh", icon: Sparkles }, { show: "unused", key: "unused", icon: CircleDashed }, { show: "risky", key: "risky", icon: TriangleAlert },
];

const count = <T,>(values: T[]) => values.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<T, number>());

function facets(rows: ToolRow[], filter: ToolFilter, onFilter: Props["onFilter"]): FacetDef[] {
  const say = TOOLS_SAY();
  const origins = count(rows.map((r) => r.origin));
  // Offered even with none yet: choosing it says so.
  if (!origins.has("toolbox")) origins.set("toolbox", 0);
  const reaches = count(rows.flatMap((r) => r.reach ?? []));
  const roles = count(rows.flatMap((r) => r.roles.filter((x) => x.access !== "no").map((x) => x.name)));
  return [
    { id: "origin", label: say.origin, icon: Package, selected: filter.origin, onChange: (origin) => onFilter({ origin }),
      options: [...origins].map(([value, n]) => ({ value, label: say.origins[value], count: n })) },
    { id: "reach", label: say.reach, icon: ShieldCheck, selected: filter.reach, onChange: (reach) => onFilter({ reach }),
      options: (Object.keys(REACH_LOOK) as (keyof typeof REACH_LOOK)[]).map((value) => ({ value, label: say.reachNames[value], icon: REACH_LOOK[value].icon, tone: REACH_LOOK[value].tone, count: reaches.get(value) ?? 0 })) },
    { id: "role", label: say.role, icon: Wrench, selected: filter.role, onChange: (role) => onFilter({ role }),
      options: [...roles].map(([value, n]) => ({ value, label: botLabel(value), count: n })).sort((a, b) => a.label.localeCompare(b.label)) },
  ];
}

/** The numbers that answer at a glance (each a filter), then search and the finer filters. */
export function ToolsSummary({ rows, use, since, useFailed, onRetryUse, filter, onFilter }: Props) {
  const say = TOOLS_SAY();
  const stats = toolStats(rows, use);
  const labels = { all: say.all, fresh: say.fresh, unused: say.unused, risky: say.risky };
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={say.summary} className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {TILES.map(({ show, key, icon: Icon }) => {
          const n = stats[key], on = show !== "" && filter.show === show;
          return (
            <button key={key} type="button" aria-pressed={show === "" ? undefined : on} disabled={n === undefined}
              onClick={() => onFilter(show === "" ? { q: "", show: "", origin: [], reach: [], role: [] } : { show: on ? "" : show })}
              className={cn("flex min-h-20 min-w-0 flex-col items-start justify-between gap-1 rounded-lg border bg-card p-3 text-left outline-hidden hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50",
                on && "border-foreground bg-accent")}>
              <span className="flex w-full items-center justify-between gap-2">
                <span className="text-2xl leading-none font-semibold tabular-nums">{n === undefined ? "…" : fmtInt(n)}</span>
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </span>
              <span className="text-xs text-muted-foreground">{labels[key]}</span>
            </button>
          );
        })}
      </div>
      <p className="flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {useFailed
          ? <span role="alert">{say.useFailed} <Button type="button" variant="link" size="xs" onClick={onRetryUse}>{say.retry}</Button></span>
          : since === undefined ? null : since === null ? say.noSince : say.since(shortDate(since))}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={filter.q} onChange={(e) => onFilter({ q: e.target.value })} aria-label={say.search} placeholder={say.search}
          className="h-11 w-full sm:h-8 sm:w-64" />
        {facets(rows, filter, onFilter).map((f) => <FacetFilter key={f.id} facet={f} />)}
        {isFiltering(filter) && <Button type="button" variant="ghost" size="sm" onClick={() => onFilter({ q: "", show: "", origin: [], reach: [], role: [] })}>{say.clear}</Button>}
      </div>
    </div>
  );
}
