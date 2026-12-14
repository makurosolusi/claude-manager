import type { ReactNode } from "react";

/** A card with a summary row that opens its body; pass-through stub until G1 adds the collapse (`id` keys the saved open state). */
export function CollapsibleCard(p: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; id: string }) {
  return <div>{p.summary}{p.children}</div>;
}
