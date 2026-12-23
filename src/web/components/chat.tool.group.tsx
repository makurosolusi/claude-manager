import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, Info, LoaderCircle } from "lucide-react";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { groupSummary, workStepsLabel } from "@/lib/chat.tool.line.ts";
import { plural } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { groupHolds, REVEAL_TOOL_EVENT } from "@/lib/shells.view.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

/**
 * Consecutive tool calls between the manager's messages as one quiet line: "3 work steps · 13s", collapsed by default.
 * The technical sentence ("Ran 4 commands, used brain_add") is its tooltip. While collapsed, running calls and the one that
 * ended the work in failure (`failedId`) stay visible under the line; other errors are only counted as grey notes. Opening
 * adds the rest in the same list (same keys), so a pinned row keeps its own open state.
 */
export function ToolGroup({ tools, hidePaths, defaultOpen = false, failedId }: { tools: ToolCall[]; hidePaths?: boolean; defaultOpen?: boolean; failedId?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  // A shell drawer's "show the call" asks the group holding the call to open, so its row exists to scroll to.
  useEffect(() => {
    const reveal = (e: Event) => { if (groupHolds(tools, (e as CustomEvent<string>).detail)) setOpen(true); };
    window.addEventListener(REVEAL_TOOL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_TOOL_EVENT, reveal);
  }, [tools]);
  if (tools.length === 0) return null;
  // Opened on purpose (defaultOpen): one call is just its row.
  if (tools.length === 1 && defaultOpen) return <ToolRow tool={tools[0]!} hidePaths={hidePaths} broke={tools[0]!.id === failedId} defaultOpen />;
  const s = groupSummary(tools);
  const broke = tools.some((t) => t.id === failedId && t.status === "error");
  const notes = s.failed - (broke ? 1 : 0);
  const shown = open ? tools : tools.filter((t) => t.status === "running" || (broke && t.id === failedId));
  const Status = s.running > 0 ? <LoaderCircle aria-label="running" className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
    : broke ? <CircleAlert aria-label="failed" className="size-3.5 shrink-0 text-tone-danger-fg" />
    : notes > 0 ? <Info aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    : <Check aria-label="done" className="size-3.5 shrink-0 text-tone-success-fg" />;
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border/60">
      <button type="button" aria-expanded={open} title={s.text} onClick={() => setOpen((o) => !o)} className="flex min-h-8 w-full cursor-pointer items-center gap-2 px-3 py-1 text-left text-xs text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 truncate">{workStepsLabel(tools.length)}</span>
        {broke && <ToneBadge tone="danger">1 failed</ToneBadge>}
        {notes > 0 && <span className="shrink-0">{plural(notes, "note")}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {s.ms !== null && <span>· {fmtSpan(s.ms)}</span>}
          {Status}
        </span>
      </button>
      {shown.length > 0 && <div className="flex flex-col divide-y border-t">{shown.map((t) => <ToolRow key={t.id} tool={t} hidePaths={hidePaths} broke={t.id === failedId} bare />)}</div>}
    </div>
  );
}
