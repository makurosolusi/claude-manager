import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { CodeBlock } from "@/components/claude.md.preview.tsx";
import { ImageGrid } from "@/components/chat.images.tsx";
import { cn } from "@/lib/cn.ts";
import { diffOf } from "@/lib/chat.tool.line.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** Output lines shown before "Show all". */
export const OUTPUT_FOLD_LINES = 12;
/** The host cuts a result preview at this many characters (TOOL_RESULT_PREVIEW_MAX in src/host/chat.events.map.ts). */
const PREVIEW_CUT_CHARS = 2048;

const SAY = words(
  { empty: "(no output)", showAll: (n: number) => `Show all (${n} lines)`, cut: "Output cut at 2 KB" },
  { empty: "(tidak ada keluaran)", showAll: (n) => `Tampilkan semua (${fmtInt(n)} baris)`, cut: "Keluaran dipotong di 2 KB" },
);

/** Edit lines as a diff: removed lines red, added lines green, in monospace. */
export function DiffBlock({ diff }: { diff: string }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-md border bg-muted/40 py-1 font-mono text-xs leading-5">
      {diff.split("\n").map((l, n) => (
        <code key={n} className={cn("block px-3 break-all whitespace-pre-wrap", l.startsWith("-") && "bg-tone-danger-bg/40", l.startsWith("+") && "bg-tone-success-bg/40")}>{l || " "}</code>
      ))}
    </pre>
  );
}

/** A result preview folded to its first lines, with Show all; red on error, and a note when the host cut it. */
export function OutputBlock({ text, error }: { text: string; error: boolean }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const folded = !all && lines.length > OUTPUT_FOLD_LINES;
  return (
    <div className="flex flex-col gap-1">
      <pre className={cn("max-h-80 overflow-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs leading-5 break-all whitespace-pre-wrap", error && "border-tone-danger-fg/40 text-tone-danger-fg")}>
        {text ? (folded ? lines.slice(0, OUTPUT_FOLD_LINES).join("\n") : text) : SAY().empty}
      </pre>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        {folded && <button type="button" onClick={() => setAll(true)} className="min-h-6 rounded-sm underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">{SAY().showAll(lines.length)}</button>}
        {text.length >= PREVIEW_CUT_CHARS && <span>{SAY().cut}</span>}
      </div>
    </div>
  );
}

/** What an opened call shows: its input (command, diff or JSON) and its output. */
export function ToolBlocks({ tool, hidePaths }: { tool: ToolCall; hidePaths?: boolean }) {
  const hide = (text: string) => (hidePaths === true ? taskText(text, true) : text);
  const input = tool.input && typeof tool.input === "object" ? (tool.input as Record<string, unknown>) : {};
  const diff = diffOf(tool);
  return (
    <div className="flex flex-col gap-2 border-t bg-background/40 px-3 py-2">
      {tool.name === "Bash" && typeof input.command === "string" ? <CodeBlock code={hide(input.command)} lang="bash" />
        : diff !== null ? <DiffBlock diff={hide(diff)} />
        : <CodeBlock code={hide(JSON.stringify(tool.input, null, 2) ?? "")} lang="json" />}
      {tool.preview !== undefined && <OutputBlock text={hide(tool.preview)} error={tool.status === "error"} />}
      {tool.images && tool.images.length > 0 && <ImageGrid images={tool.images} owner={tool.id} />}
    </div>
  );
}
