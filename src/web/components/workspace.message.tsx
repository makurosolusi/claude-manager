import { useState, type ReactNode } from "react";
import { Brain, Check, ChevronRight, Copy, LoaderCircle, RotateCcw } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { StreamCaret } from "@/components/manager.chat.text.tsx";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import type { ToolCall } from "@/lib/managers.model.ts";
import { thoughtLabel, toolSentence } from "@/lib/workspace.model.ts";

/** How long the Copy button shows "Copied", in ms. */
const COPIED_MS = 1500;

/** A reply in the page's reading style: headings, lists and code from the dashboard's markdown renderer (text nodes only, no HTML). */
export const Prose = ({ text, caret = false }: { text: string; caret?: boolean }) => (
  <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-[1.7] break-words [&_code]:text-[0.9em] [&_h1]:mt-2 [&_h2]:mt-2 [&_h3]:mt-1 [&_li]:my-0.5 [&_ol]:my-0 [&_pre]:max-w-full [&_ul]:my-0">
    <Markdown text={text} />
    {caret && <p className="-mt-3"><StreamCaret /></p>}
  </div>
);

/** What the owner said: a right-aligned bubble. */
export const UserBubble = ({ children }: { children: ReactNode }) => (
  <div className="ml-auto flex max-w-[85%] min-w-0 flex-col items-end">
    <div className="max-w-full rounded-[10px] bg-secondary px-3.5 py-2 text-[15px] leading-6 break-words whitespace-pre-wrap text-secondary-foreground">{children}</div>
  </div>
);

/** A reply action button: always visible on touch and under the last reply, on hover or focus with a mouse elsewhere. */
export const ACTION = "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground opacity-100 outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/reply:opacity-100 [@media(hover:hover)]:group-hover/reply:opacity-100 [@media(hover:hover)]:group-data-[last]/reply:opacity-100";

/** Copy of a text (a whole reply, a system message); always visible on touch, on hover or focus with a mouse. */
export function CopyText({ text, label = "Copy reply" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), COPIED_MS); },
      (e: unknown) => console.warn(`copy failed: ${(e as Error).message}`),
    );
  return (
    <Tooltip side="bottom" content={copied ? "Copied" : "Copy"}>
      <button type="button" onClick={copy} aria-label={copied ? "Copied" : label} className={ACTION}>
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
    </Tooltip>
  );
}

/** Sends the last question again (only under the last reply, when no turn is running). */
export const RetryReply = ({ onRetry }: { onRetry: () => void }) => (
  <Tooltip side="bottom" content="Retry">
    <button type="button" onClick={onRetry} aria-label="Retry" className={ACTION}><RotateCcw aria-hidden className="size-4" /></button>
  </Tooltip>
);

const DISCLOSURE = "group flex min-h-8 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 [&::-webkit-details-marker]:hidden";
const Chevron = () => <ChevronRight aria-hidden className="size-3.5 shrink-0 group-open:rotate-90 motion-safe:transition-transform" />;

/** Collapsed "Thought for 4s"; opens to what Claude thought, when it was captured. */
export function ThoughtRow({ ms, text }: { ms: number; text: string }) {
  return (
    <details className="min-w-0">
      <summary className={DISCLOSURE}><Chevron /><Brain aria-hidden className="size-3.5 shrink-0" />{thoughtLabel(ms)}</summary>
      {text && <p className="ml-5 border-l pl-3 text-sm leading-6 whitespace-pre-wrap text-muted-foreground">{text}</p>}
    </details>
  );
}

/** Tool calls as one plain sentence ("Read 3 files, ran a command"); opens to the individual calls. */
export function ToolSummary({ tools }: { tools: ToolCall[] }) {
  if (tools.length === 0) return null;
  const running = tools.some((t) => t.status === "running");
  const failed = tools.some((t) => t.status === "error");
  return (
    <details className="min-w-0">
      <summary className={DISCLOSURE}>
        <Chevron />
        <span className="truncate">{toolSentence(tools)}{failed && " (one failed)"}</span>
        {running && <LoaderCircle aria-label="working" className="size-3.5 shrink-0 motion-safe:animate-spin" />}
      </summary>
      <ol aria-label="Steps" className="mt-1 ml-[7px] flex flex-col gap-1.5 border-l pl-4">
        {tools.map((t) => (
          <li key={t.id} className="relative min-w-0 before:absolute before:top-3 before:-left-[21px] before:size-2.5 before:rounded-full before:border-2 before:border-background before:bg-muted-foreground/50">
            <ToolRow tool={t} />
          </li>
        ))}
      </ol>
    </details>
  );
}
