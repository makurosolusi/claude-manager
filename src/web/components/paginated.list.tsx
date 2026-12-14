import type { ReactNode } from "react";

/** A list that shows `pageSize` items and a more button; pass-through stub until G1 adds paging (`noun` names the items in the button). */
export function PaginatedList<T>(p: { items: T[]; pageSize?: number; render: (t: T) => ReactNode; more?: () => void; hasMore?: boolean; noun: string }) {
  return <>{p.items.map((t) => p.render(t))}</>;
}
