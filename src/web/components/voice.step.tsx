import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

// Settings › Voice: the frame its cards share, and one line that opens on click.

/** A card with its title and one plain sentence above it. */
export function Step({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-0.5 px-1">
        <h2 id={id} className="text-base font-semibold text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      <div className="flex flex-col gap-1 overflow-clip rounded-lg bg-card">{children}</div>
    </section>
  );
}

/** One line: what it is and what it is set to; a click opens the choices. A native <details>, so a link to a control inside opens it. */
export function UseRow({ title, line, note, spot, children }: {
  title: string; line: ReactNode;
  /** What to know about the choice; stays visible while closed. */ note?: string | null;
  /** `data-spot` of the opened part. */ spot?: string; children: ReactNode;
}) {
  return (
    <details className="group/use">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50 focus-ring-inset [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">{title}</span>
          <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{line}</span>
          {note && <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{note}</span>}
        </span>
        <span className="text-sm text-muted-foreground max-sm:sr-only group-open/use:hidden">Change</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/use:rotate-180" />
      </summary>
      <div className="flex flex-col gap-1 bg-foreground/[0.04]" data-spot={spot}>{children}</div>
    </details>
  );
}
