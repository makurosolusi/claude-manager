import { useEffect, useId, useRef, useState } from "react";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { cn } from "@/lib/cn.ts";

/** Characters per line below which a text is not assumed to overflow (before it is measured). */
const CHARS_PER_LINE = 60;

/** Text cut to 2 or 3 lines with a Show more / Show less toggle (shown only when the text overflows). `markdown` renders it as markdown; `links={false}` shows URLs as text, for text that is not ours. */
export function ClampedText({ text, lines = 3, markdown, links = true }: { text: string; lines?: 2 | 3; markdown?: boolean; links?: boolean }) {
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(text.length > CHARS_PER_LINE * lines || text.split("\n").length > lines); // a guess until measured
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const el = box.current;
    if (el && !open) setOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [text, lines, open]);
  return (
    <div className="min-w-0">
      <div ref={box} id={id} className={cn("text-sm break-words", !open && (lines === 2 ? "line-clamp-2" : "line-clamp-3"), !markdown && "whitespace-pre-wrap")}>
        {markdown ? <Markdown text={text} links={links} /> : text}
      </div>
      {(overflow || open) && (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}
          className="mt-1 inline-flex min-h-11 items-center rounded px-1 text-xs text-primary outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-6">
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
