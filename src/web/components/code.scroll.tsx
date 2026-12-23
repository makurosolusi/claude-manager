import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { WrapText } from "lucide-react";
import { fadeEdges, fadeMask } from "@/components/ui/scroll.fade.tsx";
import { useCodeWrap } from "@/lib/code.wrap.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ wrap: "Wrap lines" }, { wrap: "Bungkus baris" });

/**
 * The text of a code block: a line too long for the box fades at the edge it goes on, and `tools` (the block's title row) gets the
 * "Wrap lines" switch, shown only when a line is cut or wrapping is on. The scroll bar stays: a mouse has no other way sideways.
 */
export function CodeScroll({ code, className, tools }: { code: string; className?: string; tools: (wrap: ReactNode) => ReactNode }) {
  const [wrap, toggle] = useCodeWrap();
  const ref = useRef<HTMLPreElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = fadeEdges({ pos: el.scrollLeft, size: el.scrollWidth, view: el.clientWidth });
    setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, []);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !ref.current) return measure();
    // The observer tells once by itself, after the layout and before the paint. Asking here would lay the page out anew for each block of a long chat.
    const watch = new ResizeObserver(measure);
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [measure, code, wrap]);
  const button = (wrap || edges.start || edges.end) && (
    <button type="button" aria-pressed={wrap} onClick={toggle}
      className="inline-flex h-6 items-center gap-1 rounded px-1.5 outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring aria-pressed:text-tone-info-fg max-sm:h-11">
      <WrapText aria-hidden className="size-3.5" />{SAY().wrap}
    </button>
  );
  return (
    <>
      {tools(button)}
      <pre ref={ref} data-code-scroll="" onScroll={measure} style={fadeMask("x", edges)} className={cn("overflow-auto font-mono text-xs", wrap && "break-words whitespace-pre-wrap", className)}><code>{code}</code></pre>
    </>
  );
}
