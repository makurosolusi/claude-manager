import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";

const SAY = words({ notes: (n: number) => (n === 1 ? "note" : "notes") }, { notes: () => "catatan" });

/** Where the list sits: on the page (the window scrolls it on phones, its own box from `md` up) or in the floating panel (always its own box). */
export type ListSurface = "page" | "panel";
/** The sticky header covers the rows it slides over; on phones the page's stops under the app's top bar. */
const STICKY: Readonly<Record<ListSurface, string>> = { page: "top-0 bg-background max-md:top-12", panel: "top-0 bg-popover" };

/** One group of notes: a header that stays in view and opens or closes it, then its rows (`children`; none while closed). `more`: there are further notes the list did not read. */
export function NoteGroupSection({ title, count, more, open, surface, onToggle, children }: { title: string; count: number; more: boolean; open: boolean; surface: ListSurface; onToggle: () => void; children: ReactNode }) {
  const body = useId();
  return (
    <section aria-label={title} className="flex flex-col">
      <h3 className={cn("sticky m-0", Z.raised, STICKY[surface])}>
        <button type="button" aria-expanded={open} aria-controls={body} onClick={onToggle}
          className="focus-ring-inset group/head flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-meta font-semibold text-foreground hover:bg-surface-hover max-sm:min-h-touch">
          <span className="min-w-0 truncate">{title}</span>
          <span className="shrink-0 rounded-full bg-muted px-1.5 font-medium text-muted-foreground tabular-nums"><span className="sr-only">, </span>{count}{more && "+"}<span className="sr-only"> {SAY().notes(count)}</span></span>
          <ChevronDown aria-hidden className={cn("ml-auto size-4 shrink-0 text-muted-foreground group-hover/head:text-foreground motion-safe:transition-transform motion-safe:duration-(--motion-layout)", !open && "-rotate-90")} />
        </button>
      </h3>
      <div id={body} hidden={!open} className="pb-2">{open && children}</div>
    </section>
  );
}
