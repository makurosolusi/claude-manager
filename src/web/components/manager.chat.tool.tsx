import { useState } from "react";
import { Check, ChevronRight, CircleAlert, Copy, Info } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { ToolBlocks } from "@/components/chat.tool.blocks.tsx";
import { actOfTool } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { copyOf, noteReason, toolLine, toolMs }from "@/lib/chat.tool.line.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { toolAnchor } from "@/lib/shells.view.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

/** How long the row's Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;
const FOCUS = "focus-ring-inset";
const HOVER_ACTION = `inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-100 hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 max-sm:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/tool:opacity-100 [@media(hover:hover)]:group-hover/tool:opacity-100 ${FOCUS}`;

const SAY = words(
  { copied: "Copied", copy: "Copy", waiting: "Waiting for output…", answer: "Waiting for your answer", failed: "failed", done: "done" },
  { copied: "Tersalin", copy: "Salin", waiting: "Menunggu keluaran…", answer: "Menunggu jawaban Anda", failed: "gagal", done: "selesai" },
);

/** Only this ticks each second, not the row around it. */
const Running = ({ since }: { since: number | undefined }) => {
  const now = useNow(SECOND_TICK_MS);
  return since === undefined ? null : <span className="text-xs tabular-nums">{fmtSpan(now - since)}</span>;
};

function CopyInput({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
      (err: unknown) => console.warn(`copy tool input failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  return (
    <button type="button" onClick={copy} aria-label={copied ? SAY().copied : SAY().copy}className={HOVER_ACTION}>
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
    </button>
  );
}

/**
 * One tool call as a compact line: icon, what it did (the command, or a short sentence), duration, status.
 * The whole line is the toggle (aria-expanded) and opens the input and output. `bare` drops the frame inside a group.
 * An error is a grey note with its reason; only the call that ended the work (`broke`) is red.
 */
export function ToolRow({ tool, hidePaths, bare = false, defaultOpen = false, broke = false }: { tool: ToolCall; hidePaths?: boolean; bare?: boolean; defaultOpen?: boolean; broke?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const Icon = toolIcon(tool.name);
  const line = toolLine(tool, hidePaths);
  const failed = broke && tool.status === "error";
  const note = !failed && tool.status === "error";
  const took = toolMs(tool);
  const act = actOfTool(tool.name);
  const wait = tool.status === "running" ? (tool.input as { description?: unknown } | null)?.description : undefined;
  return (
    <div id={toolAnchor(tool.id)} className={cn("group/tool min-w-0 scroll-mt-24 text-[13px]", !bare && "overflow-hidden rounded-lg bg-foreground/[0.04]")}>
      <div className="flex items-center hover:bg-surface-hover">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={line.title} className={`flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 pl-3 text-left max-sm:min-h-11 ${FOCUS} focus-visible:-outline-offset-2`}>
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          {/* Still: what the step is; while it runs the same box holds the moving picture. */}
          {tool.status === "running" ? <ActMark act={act} alone /> : <Icon aria-hidden className={cn("size-3.5 shrink-0", failed ? "text-tone-danger-fg" : "text-muted-foreground")} />}
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className={cn("truncate", line.mono && "font-mono text-xs", failed && "text-tone-danger-fg", note && "text-muted-foreground")}>{line.text}</span>
            {note && <span className="truncate text-xs text-muted-foreground">{noteReason(tool)}</span>}
            {tool.status === "running" && <span className="truncate text-xs text-muted-foreground">{act === "you" ? SAY().answer : typeof wait === "string" && wait ? stripTaskId(wait) : SAY().waiting}</span>}
          </span>
          {!!line.added && <span className="shrink-0 text-xs text-tone-success-fg tabular-nums">+{line.added}</span>}
          {!!line.removed && <span className="shrink-0 text-xs text-tone-danger-fg tabular-nums">−{line.removed}</span>}
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
            {tool.status === "running" ? <Running since={tool.startedAt} />
              : <>{took !== null && <span className="text-xs tabular-nums">{fmtSpan(took)}</span>}{failed ? <CircleAlert aria-label={SAY().failed} className="size-3.5 text-tone-danger-fg" /> : note ? <Info aria-hidden className="size-3.5" /> : <Check aria-label={SAY().done}className="size-3.5 text-tone-success-fg" />}</>}
          </span>
        </button>
        <span className="px-2"><CopyInput text={copyOf(tool)} /></span>
      </div>
      {/* The blocks colour their output by status; a note's output stays neutral. */}
      {open && <ToolBlocks tool={note ? { ...tool, status: "done" } : tool} hidePaths={hidePaths} />}
    </div>
  );
}
