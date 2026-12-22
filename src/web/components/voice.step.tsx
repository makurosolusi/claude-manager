import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { SPOT_REVEAL_EVENT } from "@/lib/spotlight.ts";

// Settings › Voice: the frame its three steps share, one line that opens on click, and opening a hidden tab for a link.

/** A numbered step: its number, title and one plain sentence, then its card. */
export function Step({ n, title, hint, children }: { n: number; title: string; hint: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-start gap-3 px-1">
        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-card text-sm font-semibold tabular-nums text-foreground">{n}</span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={id} className="text-base font-semibold text-foreground"><span className="sr-only">Step {n}: </span>{title}</h2>
          <p className="text-sm text-muted-foreground">{hint}</p>
        </div>
      </div>
      <div className="flex flex-col divide-y overflow-clip rounded-lg border bg-card">{children}</div>
    </section>
  );
}

/** One line of step 3: what it is and what it is set to; a click opens the choices. A native <details>, so a link to a control inside opens it. */
export function UseRow({ title, line, warn, spot, children }: {
  title: string; line: ReactNode;
  /** Why the owner's choice isn't what runs; stays visible while closed. */ warn?: string | null;
  /** `data-spot` of the opened part. */ spot?: string; children: ReactNode;
}) {
  return (
    <details className="group/use">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50 focus-ring-inset [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">{title}</span>
          <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{line}</span>
          {warn && <span className="flex items-start gap-1.5 text-sm text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{warn}</span></span>}
        </span>
        <span className="text-sm text-muted-foreground max-sm:sr-only group-open/use:hidden">Change</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/use:rotate-180" />
      </summary>
      <div className="flex flex-col divide-y border-t bg-muted/20" data-spot={spot}>{children}</div>
    </details>
  );
}

/** Calls `open` with the target of a `?focus=` link inside `box` before it is scrolled to, and draws at once: a hidden tab is visible by then. */
export function useReveal(box: RefObject<HTMLElement | null>, open: (target: HTMLElement) => void): void {
  const last = useRef(open);
  last.current = open;
  useEffect(() => {
    const el = box.current;
    const on = (e: Event) => flushSync(() => last.current(e.target as HTMLElement));
    el?.addEventListener(SPOT_REVEAL_EVENT, on);
    return () => el?.removeEventListener(SPOT_REVEAL_EVENT, on);
  }, [box]);
}

/** A label over its control. */
export function Field({ label, htmlFor, className, children }: { label: string; htmlFor: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}
