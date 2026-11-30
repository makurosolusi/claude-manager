import { X } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { agentFacts, AgentStatus, FactList, OwnerBadge } from "@/components/agent.card.tsx";
import { UsedBy, type UsesState } from "@/components/agent.usedby.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { MAX_COMPARE, purposeText } from "@/lib/agents.owner.ts";
import { toolsLabel } from "@/lib/agents.table.ts";

const NO_TOOL_LIST = "Tool list not published";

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
  return (
    <Panel title="Compare" count={names.length} action={<Button size="sm" variant="ghost" onClick={onClear}>Clear compare</Button>}>
      {names.length === 1 && <p className="text-sm text-muted-foreground">Choose Compare on another agent to see them side by side, {MAX_COMPARE} at most.</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {names.map((name) => {
          const row = items.find((r) => r.name === name);
          return (
            <section key={name} aria-label={name} className="flex min-w-0 flex-col gap-2 rounded-md border p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 text-sm font-semibold break-words">{name}</h3>
                <Button size="icon-sm" variant="ghost" className="max-sm:size-11" aria-label={`Remove ${name} from compare`} onClick={() => onRemove(name)}><X aria-hidden /></Button>
              </div>
              {!row ? <p className="text-sm text-muted-foreground">No agent with this name.</p> : (
                <>
                  <div className="flex flex-wrap gap-1.5"><OwnerBadge row={row} /><AgentStatus row={row} /></div>
                  <p className="text-sm text-muted-foreground">{purposeText(row)}</p>
                  <FactList facts={[...agentFacts(row, write), ["Tools", row.source === "unknown" || (row.source === "plugin" && !row.origin) ? NO_TOOL_LIST : toolsLabel(row).replace(/^—$/, NO_TOOL_LIST)], ["Used by", <UsedBy uses={usesOf(name)} requests={row.usage.requests} />]]} />
                </>
              )}
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
