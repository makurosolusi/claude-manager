import { useState } from "react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { TEAM_CHIP, TEAM_CHIP_FALLBACK } from "@/lib/divisions.view.ts";

interface Props {
  pool: readonly PoolAgent[];
  selected: ReadonlySet<string>;
  /** The division's manager: it cannot be on its own roster. */
  manager: string;
  labels: Record<string, string>;
  onToggle: (name: string) => void;
}

/** Checkbox list over the pool (your team plus Claude Code's built-ins) with a search box; each row is a 44 px tap target. */
export function DivisionAssignPicker({ pool, selected, manager, labels, onToggle }: Props) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = pool.filter((p) => p.name !== manager && (!needle || `${p.name} ${p.description}`.toLowerCase().includes(needle)));
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="text-sm font-medium">Roster <span className="font-normal text-muted-foreground">({selected.size} selected)</span></legend>
      <Input type="search" aria-label="Search agents" placeholder="Search agents" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="flex max-h-72 flex-col overflow-y-auto rounded-md border">
        {shown.map((p) => (
          <li key={p.name} className="border-b last:border-b-0">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-surface-hover">
              <input type="checkbox" className="size-4 shrink-0" checked={selected.has(p.name)} onChange={() => onToggle(p.name)} />
              <span className="shrink-0 rounded-full bg-muted p-0.5"><AgentAvatar role={p.name} size={24} decorative /></span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-1.5 text-sm">
                  {p.name}
                  {p.kind === "builtin" && <span className="text-xs text-muted-foreground">Claude Code</span>}
                  {p.disabled && <span className="text-xs text-muted-foreground">off</span>}
                  {labels[p.name] && <span className={cn("rounded-sm border px-1 text-xs", TEAM_CHIP[labels[p.name]!] ?? TEAM_CHIP_FALLBACK)}>{labels[p.name]}</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{p.description}</span>
              </span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="px-3 py-3 text-sm text-muted-foreground">No agent matches "{q}".</li>}
      </ul>
    </fieldset>
  );
}
