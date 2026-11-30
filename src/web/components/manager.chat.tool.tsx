import { ChevronRight, LoaderCircle } from "lucide-react";
import { summarizeInput } from "@/lib/approval.summary.ts";
import { cn } from "@/lib/cn.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import type { ToolCall } from "@/lib/managers.model.ts";

const STATUS_TEXT = { running: "running", done: "done", error: "failed" } as const;

const inputOf = (t: ToolCall): Record<string, unknown> => (t.input && typeof t.input === "object" ? (t.input as Record<string, unknown>) : {});

/** One tool call as a collapsed line (icon, name, short summary, status); opens to the input and the capped result preview. */
export function ToolRow({ tool }: { tool: ToolCall }) {
  const Icon = toolIcon(tool.name);
  const summary = summarizeInput(inputOf(tool));
  return (
    <details className="group min-w-0 rounded-md border bg-card text-xs">
      <summary className="flex min-h-8 max-sm:min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform" />
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{summary}</span>
        {tool.status === "running" ? (
          <LoaderCircle aria-label="running" className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
        ) : (
          <span className={cn("shrink-0", tool.status === "error" ? "text-tone-danger-fg" : "text-muted-foreground")}>{STATUS_TEXT[tool.status]}</span>
        )}
      </summary>
      <div className="flex flex-col gap-2 border-t px-2 py-2">
        <pre className="max-h-40 overflow-auto rounded-sm bg-muted/50 px-2 py-1 font-mono break-all whitespace-pre-wrap">{JSON.stringify(tool.input, null, 2)}</pre>
        {tool.preview !== undefined && (
          <pre className={cn("max-h-60 overflow-auto rounded-sm bg-muted/50 px-2 py-1 font-mono break-all whitespace-pre-wrap", tool.status === "error" && "text-tone-danger-fg")}>
            {tool.preview || "(no output)"}
          </pre>
        )}
      </div>
    </details>
  );
}
