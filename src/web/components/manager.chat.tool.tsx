import { useState } from "react";
import { Check, ChevronRight, CircleAlert, Copy, LoaderCircle } from "lucide-react";
import { ToolBlocks } from "@/components/chat.tool.blocks.tsx";
import { cn } from "@/lib/cn.ts";
import { toolLine, toolMs } from "@/lib/chat.tool.line.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

/** How long the row's Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;
const HOVER_ACTION = "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/tool:opacity-100 [@media(hover:hover)]:group-hover/tool:opacity-100";

const Running = ({ since }: { since: number | undefined }) => {
  const now = useNow(SECOND_TICK_MS);
  return <>{since !== undefined && <span className="text-xs tabular-nums">{fmtSpan(now - since)}</span>}<LoaderCircle aria-label="running" className="size-3.5 shrink-0 motion-safe:animate-spin" /></>;
};

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault();
    e.stopPropagation();
    navigator.clipboard.writeText(text).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
      (err: unknown) => console.warn(`copy tool line failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  };
  return (
    <button type="button" onClick={copy} aria-label={copied ? "Copied" : "Copy"} className={HOVER_ACTION}>
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
    </button>
  );
}

/**
 * One tool call as a compact line: icon, what it did (the command, or a short sentence), duration, status.
 * Opens to the input and output. `bare` drops the frame when the row sits inside a group.
 */
export function ToolRow({ tool, hidePaths, bare = false }: { tool: ToolCall; hidePaths?: boolean; bare?: boolean }) {
  const Icon = toolIcon(tool.name);
  const line = toolLine(tool, hidePaths);
  const failed = tool.status === "error";
  const took = toolMs(tool);
  const wait = tool.status === "running" ? (tool.input as { description?: unknown } | null)?.description : undefined;
  return (
    <details className={cn("group/tool min-w-0 text-[13px]", !bare && "rounded-lg border bg-card")}>
      <summary title={line.title} className="flex min-h-7 max-sm:min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-0.5 outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <Icon aria-hidden className={cn("size-3.5 shrink-0", failed ? "text-tone-danger-fg" : "text-muted-foreground")} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className={cn("truncate", line.mono && "font-mono text-xs", failed && "text-tone-danger-fg")}>{line.text}</span>
          {tool.status === "running" && <span className="truncate text-xs text-muted-foreground">{typeof wait === "string" && wait ? wait : "Waiting for output…"}</span>}
        </span>
        {line.added !== undefined && <span className="shrink-0 text-xs text-tone-success-fg tabular-nums">+{line.added}</span>}
        {line.removed !== undefined && line.removed > 0 && <span className="shrink-0 text-xs text-tone-danger-fg tabular-nums">−{line.removed}</span>}
        <CopyLine text={line.text} />
        <ChevronRight aria-hidden className="hidden size-3.5 shrink-0 text-muted-foreground group-open/tool:rotate-90 motion-safe:transition-transform [@media(hover:hover)]:inline [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tool:opacity-100" />
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {tool.status === "running" ? <Running since={tool.startedAt} />
            : <>{took !== null && <span className="text-xs tabular-nums">{fmtSpan(took)}</span>}{failed ? <CircleAlert aria-label="failed" className="size-3.5 text-tone-danger-fg" /> : <Check aria-label="done" className="size-3.5 text-tone-success-fg" />}</>}
        </span>
      </summary>
      <ToolBlocks tool={tool} />
    </details>
  );
}
