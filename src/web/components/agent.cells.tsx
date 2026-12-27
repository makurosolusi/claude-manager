import { TriangleAlert } from "lucide-react";
import type { AgentRow, AgentScope } from "../../server/agents.types.ts";
import { Truncate } from "@/components/ui/truncate.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { toolsLabel } from "@/lib/agents.table.ts";
import { words } from "../../lang/lang.ts";

/** Scope states that need attention (a warning picture in the chip). */
export const ATTENTION: AgentScope["state"][] = ["edited", "shadowed", "missing"];

const SAY = words<Record<AgentScope["state"], string>>(
  { installed: "installed", edited: "edited", missing: "missing", shadowed: "shadowed" },
  { installed: "terpasang", edited: "diubah", missing: "hilang", shadowed: "tertimpa" },
);
/** The shown name of a scope's state. */
export const scopeState = (state: AgentScope["state"]): string => SAY()[state];

/** Tools as text ("All tools", "Read-only · 3", "Read, Edit +1"); the title lists every tool. */
export function ToolsCell({ row }: { row: Pick<AgentRow, "name" | "source" | "tools" | "disallowed_tools"> }) {
  return <Truncate className="text-[13px] text-muted-foreground">{toolsLabel(row)}</Truncate>;
}

/** One scope chip; edited, shadowed or missing files get a warning picture and say why in the title. */
export function ScopeChip({ scope }: { scope: AgentScope }) {
  const warn = ATTENTION.includes(scope.state);
  return (
    <span title={`${scope.scope}: ${scopeState(scope.state)} (${scope.path})`} className="inline-flex h-5 items-center gap-1 rounded-sm bg-foreground/[0.06] px-1.5 text-xs whitespace-nowrap">
      {warn && <TriangleAlert aria-hidden className={cn("size-3 shrink-0", TONE_CLASSES.warning.text)} />}
      {scope.scope}
      {warn && <span className="sr-only"> ({scopeState(scope.state)})</span>}
    </span>
  );
}
