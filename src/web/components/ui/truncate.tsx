import { useEffect, useState } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";

/** True when the element's text is wider than its box (it shows an ellipsis). */
export const isCut = (el: Pick<HTMLElement, "scrollWidth" | "clientWidth">) => el.scrollWidth > el.clientWidth;

/** The one-line text and, when `cut`, a tooltip with the full text. Split from Truncate so both states render without a DOM. */
export function TruncateView({ text, cut, className, refCb }: { text: string; cut: boolean; className?: string; refCb?: (el: HTMLElement | null) => void }) {
  const line = <span ref={refCb} className={cn("block truncate", className)}>{text}</span>;
  // The wrapper takes the same layout classes (flex-1, min-w-0) so the text keeps its width and stays cut once the tooltip wraps it.
  return cut ? <Tooltip content={text} className={cn("min-w-0 max-w-full", className)}>{line}</Tooltip> : line;
}

/**
 * One line of text that ends in an ellipsis; the full text shows in a tooltip only when it really is cut (a short name gets none).
 * Re-measured when the box resizes.
 */
export function Truncate({ children, className }: { children: string; className?: string }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    if (!el) return;
    const measure = () => setCut(isCut(el));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, children]);
  return <TruncateView text={children} cut={cut} className={className} refCb={setEl} />;
}
