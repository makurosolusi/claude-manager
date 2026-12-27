import { Columns2, X } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { agentFacts, AgentStatus, FactList, OwnerBadge } from "@/components/agent.card.tsx";
import { UsedBy, type UsesState } from "@/components/agent.usedby.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { MAX_COMPARE, purposeText } from "@/lib/agents.owner.ts";
import { toolsLabel } from "@/lib/agents.table.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    noToolList: "Tool list not published", title: "Compare", clear: "Clear compare",
    one: (max: number) => `Choose Compare on another agent to see them side by side, ${max} at most.`,
    remove: (name: string) => `Remove ${name} from compare`, unknown: "No agent with this name.", tools: "Tools", usedBy: "Used by",
  },
  {
    noToolList: "List tool tidak diterbitkan", title: "Bandingkan", clear: "Kosongkan perbandingan",
    one: (max) => `Pilih Bandingkan pada agent lain untuk melihatnya berdampingan, paling banyak ${max}.`,
    remove: (name) => `Keluarkan ${name} dari perbandingan`, unknown: "Tidak ada agent dengan nama ini.", tools: "Tools", usedBy: "Dipakai oleh",
  },
);

interface Props {
  names: string[];
  items: AgentRow[];
  write: boolean;
  usesOf: (name: string) => UsesState;
  onRemove: (name: string) => void;
  onClear: () => void;
}

/** Up to three agents side by side (stacked on phones); a name no longer known says so. */
export function AgentsCompare({ names, items, write, usesOf, onRemove, onClear }: Props) {
  if (!names.length) return null;
  const t = SAY();
  return (
    <Panel icon={Columns2} title={t.title}count={names.length} action={<Button size="sm" variant="ghost" onClick={onClear}>{t.clear}</Button>}>
      {names.length === 1 && <p className="text-sm text-muted-foreground">{t.one(MAX_COMPARE)}</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {names.map((name) => {
          const row = items.find((r) => r.name === name);
          return (
            <section key={name} aria-label={name} className="flex min-w-0 flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 text-sm font-semibold break-words">{name}</h3>
                <Button size="icon-sm" variant="ghost" className="max-sm:size-11" aria-label={t.remove(name)} onClick={() => onRemove(name)}><X aria-hidden /></Button>
              </div>
              {!row ? <p className="text-sm text-muted-foreground">{t.unknown}</p> : (
                <>
                  <div className="flex flex-wrap gap-1.5"><OwnerBadge row={row} /><AgentStatus row={row} /></div>
                  <p className="text-sm text-muted-foreground">{purposeText(row)}</p>
                  <FactList facts={[...agentFacts(row, write), [t.tools, row.source === "unknown" || (row.source === "plugin" && !row.origin) ? t.noToolList : toolsLabel(row).replace(/^—$/, t.noToolList)], [t.usedBy, <UsedBy uses={usesOf(name)} requests={row.usage.requests} />]]} />
                </>
              )}
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
