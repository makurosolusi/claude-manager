import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, LoaderCircle } from "lucide-react";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { groupSummary } from "@/lib/chat.tool.line.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { groupHolds, REVEAL_TOOL_EVENT } from "@/lib/shells.view.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

/**
 * Consecutive tool calls as one compact block: "Ran 4 commands, used brain_add · 12s", collapsed by default.
 * While collapsed, running and failed calls stay visible under the header; opening adds the rest in the same list
 * (same keys), so a pinned row keeps its own open state. One call is just its row.
 */
export function ToolGroup({ tools, hidePaths, defaultOpen = false }: { tools: ToolCall[]; hidePaths?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  // A shell drawer's "show the call" asks the group holding the call to open, so its row exists to scroll to.
  useEffect(() => {
    const reveal = (e: Event) => { if (groupHolds(tools, (e as CustomEvent<string>).detail)) setOpen(true); };
    window.addEventListener(REVEAL_TOOL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_TOOL_EVENT, reveal);
  }, [tools]);
  if (tools.length === 0) return null;
  if (tools.length === 1) return <ToolRow tool={tools[0]!} hidePaths={hidePaths} defaultOpen={defaultOpen} />;
  const s = groupSummary(tools);
  const shown = open ? tools : tools.filter((t) => t.status !== "done");
  const Status = s.running > 0 ? <LoaderCircle aria-label="running" className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
    : s.failed > 0 ? <CircleAlert aria-label="failed" className="size-3.5 shrink-0 text-tone-danger-fg" />
    : <Check aria-label="done" className="size-3.5 shrink-0 text-tone-success-fg" />;
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-9 w-full cursor-pointer items-center gap-2 px-3 py-1 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 truncate">{s.text}</span>
        {s.failed > 0 && <ToneBadge tone="danger">{s.failed} failed</ToneBadge>}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {s.ms !== null && <span>{fmtSpan(s.ms)}</span>}
          {Status}
        </span>
      </button>
      {shown.length > 0 && <div className="flex flex-col divide-y border-t">{shown.map((t) => <ToolRow key={t.id} tool={t} hidePaths={hidePaths} bare />)}</div>}
    </div>
  );
}
