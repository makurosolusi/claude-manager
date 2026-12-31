import { useState } from "react";
import { X } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { cn } from "@/lib/cn.ts";
import { rosterHint } from "@/lib/divisions.text.ts";
import { jobOf, teamChip } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";

interface Props {
  pool: readonly PoolAgent[];
  selected: ReadonlySet<string>;
  /** Names not offered at all: the division's manager, and agents already on the team when adding. */
  hidden: ReadonlySet<string>;
  /** Team size the limits are checked against (the team plus what is ticked). */
  count: number;
  limits: { warn: number; max: number };
  labels: Record<string, string>;
  onToggle: (name: string) => void;
}

/** Agent picker: ticked agents as chips above a search box, then 44 px rows with each agent's one-line job. Unticked rows lock at the limit. */
export function DivisionAssignPicker({ pool, selected, hidden, count, limits, labels, onToggle }: Props) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const offered = pool.filter((p) => !hidden.has(p.name));
  const shown = offered.filter((p) => !needle || `${p.name} ${p.description}`.toLowerCase().includes(needle));
  const full = count >= limits.max;
  const hint = rosterHint(count, limits);
  const say = DIV_SAY();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="sr-only">Agents</legend>
      {selected.size > 0 && (
        <ul aria-label={say.selectedAgents} className="flex flex-wrap gap-1.5">
          {[...selected].map((n) => (
            <li key={n}>
              <button type="button" aria-label={say.unselect(n)}onClick={() => onToggle(n)}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border bg-muted py-0.5 pr-2 pl-0.5 text-xs outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-11">
                <AgentAvatar role={n} size={22} decorative />{n}<X aria-hidden className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <SearchField value={q} onChange={setQ} label={say.searchAgents} placeholder={say.searchAgents} />
      <ul className="flex max-h-80 flex-col overflow-y-auto rounded-md bg-foreground/[0.04]">
        {shown.map((p) => {
          const on = selected.has(p.name);
          const job = jobOf(p);
          return (
            <li key={p.name}>
              <label className={cn("flex min-h-11 items-center gap-3 px-3 py-1.5", full && !on ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-hover")}>
                <input type="checkbox" className="size-4 shrink-0" checked={on} disabled={full && !on} onChange={() => onToggle(p.name)} />
                <span className="shrink-0 rounded-[26%] bg-muted p-0.5"><AgentAvatar role={p.name} size={24} decorative /></span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm">
                    {p.name}
                    {p.kind === "builtin" && <span className="text-xs text-muted-foreground">Claude Code</span>}
                    {p.disabled && <span className="text-xs text-muted-foreground">{say.turnedOff}</span>}
                    {labels[p.name] && <span className={cn("rounded-sm px-1 text-xs", teamChip(labels[p.name]!))}>{say.teamTag(labels[p.name]!)}</span>}
                  </span>
                  {job && <span title={job} className="truncate text-xs text-muted-foreground">{job}</span>}
                </span>
              </label>
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-3 py-3 text-sm text-muted-foreground">{offered.length ? say.noAgentMatches(q) : say.allHere}</li>}
      </ul>
      {hint && <p role="status" className="text-xs text-tone-warning-fg">{hint}</p>}
    </fieldset>
  );
}
