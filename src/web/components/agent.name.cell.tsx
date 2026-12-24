import { TriangleAlert } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { ATTENTION, scopeState } from "@/components/agent.cells.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { ownerLabel, statusLabel, statusText } from "@/lib/agents.owner.ts";
import { words } from "../../lang/lang.ts";
import { TONE_CLASSES, type RoleMeta } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { personaFor } from "@/lib/workspace.persona.ts";

const SAY = words({ main: "Main" }, { main: "Utama" });

const attentionNote = (scopes: AgentRow["scopes"]) =>
  scopes.filter((s) => ATTENTION.includes(s.state)).map((s) => `${s.scope}: ${scopeState(s.state)} (${s.path})`).join("\n");

interface Props {
  row: AgentRow;
  roles?: readonly RoleMeta[];
  /** Show the "Main" chip (hidden when the table is grouped by level, where a Main group says it). */
  showMain: boolean;
}

/** Agent column: role badge plus Main and needs-attention markers, with the owner and status in words below. */
export function AgentNameCell({ row, showMain }: Props) {
  const warn = attentionNote(row.scopes);
  const nick = personaFor(row.name, row.kind).nickname;
  return (
    <span className="block min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <AgentAvatar role={row.name} icon={row.icon} size={24} decorative />
        <Truncate className="min-w-0 text-sm font-medium">{nick}</Truncate>
        {nick !== row.name && <code className="min-w-0 font-mono text-xs text-muted-foreground"><Truncate>{row.name}</Truncate></code>}
        {showMain && row.main_agent && row.kind !== "external" && <ToneBadge icon={UI_ICON.crown}>{SAY().main}</ToneBadge>}
        {warn && (
          <span title={warn} className="inline-flex shrink-0">
            <TriangleAlert aria-hidden className={cn("size-3.5", TONE_CLASSES.warning.text)} />
            <span className="sr-only">{warn}</span>
          </span>
        )}
      </span>
      <Truncate className="mt-0.5 text-xs text-muted-foreground">{`${ownerLabel(row)} · ${statusLabel(statusText(row).word)}`}</Truncate>
    </span>
  );
}
