import type { AgentRow, AgentScope } from "../../server/agents.types.ts";
import { Truncate } from "@/components/ui/truncate.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { toolsLabel, toolsTitle } from "@/lib/agents.table.ts";

/** Scope states that need attention (a warning dot beside the chip). */
export const ATTENTION: AgentScope["state"][] = ["edited", "shadowed", "missing"];

/** Tools as text ("All tools", "Read-only · 3", "Read, Edit +1"); the title lists every tool. */
export function ToolsCell({ row }: { row: Pick<AgentRow, "name" | "source" | "tools" | "disallowed_tools"> }) {
  return <Truncate className="text-[13px] text-muted-foreground">{toolsLabel(row)}</Truncate>;
}

/** One scope chip; edited, shadowed or missing files get a warning dot and say why in the title. */
export function ScopeChip({ scope }: { scope: AgentScope }) {
  const warn = ATTENTION.includes(scope.state);
  return (
    <span title={`${scope.scope}: ${scope.state} (${scope.path})`} className="inline-flex h-5 items-center gap-1 rounded-sm border px-1.5 text-xs whitespace-nowrap">
      {warn && <span aria-hidden className={cn("size-1.5 rounded-full", TONE_CLASSES.warning.dot)} />}
      {scope.scope}
      {warn && <span className="sr-only"> ({scope.state})</span>}
    </span>
  );
}

/** Scope chips of a row; a dash when not installed anywhere. */
export function ScopeCell({ scopes }: { scopes: AgentScope[] }) {
  if (!scopes.length) return <span className="text-fg-subtle">—</span>;
  return <span className="inline-flex gap-1">{scopes.map((s) => <ScopeChip key={s.scope} scope={s} />)}</span>;
}