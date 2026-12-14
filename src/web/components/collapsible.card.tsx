import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn.ts";

const KEY = (id: string) => `cm.card.${id}`;

function saved(id: string, fallback: boolean): boolean {
  if (typeof localStorage === "undefined") return fallback; // server render: nothing is saved yet
  try {
    const v = localStorage.getItem(KEY(id));
    return v === null ? fallback : v === "1";
  } catch (e) {
    console.warn(`saved card state unreadable: ${e instanceof Error ? e.message : String(e)}`);
    return fallback;
  }
}

/** A card whose summary row opens and closes its body; `id` keys the open state kept in this browser. The summary sits inside one button, so it must hold no links or buttons. */
export function CollapsibleCard(p: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; id: string }) {
  const [open, setOpen] = useState(() => saved(p.id, p.defaultOpen ?? false));
  const body = useId();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(KEY(p.id), next ? "1" : "0");
    } catch (e) {
      console.warn(`card state not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return (
    <div className="rounded-lg border bg-card text-card-foreground">
      <button type="button" aria-expanded={open} aria-controls={body} onClick={toggle}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-10">
        <ChevronRight aria-hidden className={cn("size-4 flex-none text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">{p.summary}</span>
      </button>
      <div id={body} hidden={!open} className="border-t px-3 py-3">{p.children}</div>
    </div>
  );
}
