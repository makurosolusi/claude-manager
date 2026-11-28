import { useRef, useState } from "react";
import { checkState, rangeIds, toggleIds } from "@/lib/sessions.archive.ts";

/** Selected session ids with click / Shift-click range picking over whatever rows are on screen (`order`, in screen order). */
export function useRowSelection() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  return {
    selected,
    /** Row `id` was clicked; with Shift, every row from the last click to it follows its new state. */
    pick: (order: readonly string[], id: string, shift: boolean) => {
      const on = checkState([id], selected) !== "all";
      setSelected(shift ? rangeIds(selected, order, anchor.current, id, on) : toggleIds(selected, [id], on));
      anchor.current = id;
    },
    /** Checks every id in `ids`, or clears them all when they already are (page select-all, day header). */
    toggleAll: (ids: readonly string[]) => setSelected(toggleIds(selected, ids)),
    clear: () => { setSelected(new Set()); anchor.current = null; },
  };
}

export type RowSelection = ReturnType<typeof useRowSelection>;
