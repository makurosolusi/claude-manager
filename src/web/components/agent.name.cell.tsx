import { TriangleAlert } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { ATTENTION } from "@/components/agent.cells.tsx";
import { RoleBadge } from "@/components/role.badge.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { ownerLabel, statusText } from "@/lib/agents.owner.ts";
import { TONE_CLASSES, type RoleMeta } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

const attentionNote = (scopes: AgentRow["scopes"]) =>
  scopes.filter((s) => ATTENTION.includes(s.state)).map((s) => `${s.scope}: ${s.state} (${s.path})`).join("\n");

interface Props {
  row: AgentRow;
  roles?: readonly RoleMeta[];
  /** Show the "Main" chip (hidden when the table is grouped by level, where a Main group says it). */
  showMain: boolean;
}

/** Agent column: role badge plus Main and needs-attention markers, with the owner and status in words below. */
export function AgentNameCell({ row, roles, showMain }: Props) {
  const warn = attentionNote(row.scopes);
  return (
    <span className="block min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <RoleBadge role={row.name} roles={roles} />
        {showMain && row.main_agent && row.kind !== "external" && <ToneBadge icon={UI_ICON.crown}>Main</ToneBadge>}
        {warn && (
          <span title={warn} className="inline-flex shrink-0">
            <TriangleAlert aria-hidden className={cn("size-3.5", TONE_CLASSES.warning.text)} />
            <span className="sr-only">{warn}</span>
          </span>
        )}
      </span>
      <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={`${ownerLabel(row)} · ${statusText(row).word}`}>{ownerLabel(row)} · {statusText(row).word}</span>
    </span>
  );
}
