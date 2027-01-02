import { useLayoutEffect, type RefObject } from "react";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

/** The height an open card of this chat had, given back while it is `unread`: nothing below it moves when its rows come. A card `sized` by the owner is left alone. */
export function useKeptHeight(card: RefObject<HTMLElement | null>, id: DockCardId, { chat, open, unread, sized }: { chat?: string; open: boolean; unread?: boolean; sized?: boolean }): number | undefined {
  const { data, hold } = useHeld<number>(chat ? heldName("ui:dock.block.height", `${chat}/${id}`) : null);
  const measure = !!chat && open && !unread && !sized;
  useLayoutEffect(() => {
    const el = card.current;
    if (!measure || !el) return;
    const look = new ResizeObserver(() => { if (el.offsetHeight) hold(el.offsetHeight); });
    look.observe(el);
    return () => look.disconnect();
  }, [card, measure, hold]);
  return open && unread && !sized ? data : undefined;
}
