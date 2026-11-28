import { useRef, useState } from "react";
import { checkState, selectRange, toggleSelect, type TreeNode } from "@/lib/projects.tree.ts";

type Pickable = { node: Pick<TreeNode, "paths"> };

/** Selected project paths with click / Shift-click range picking over whatever row list is on screen. */
export function useSelection() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<number | null>(null);
  return {
    selected,
    /** Row `i` of `rows` was clicked; with Shift, every row from the last click to `i` follows its new state. */
    pick: (rows: readonly Pickable[], i: number, shift: boolean) => {
      const r = rows[i];
      if (!r) return;
      const on = checkState(r.node, selected) !== "all";
      setSelected(shift && anchor.current !== null ? selectRange(selected, rows, anchor.current, i, on) : toggleSelect(selected, r.node, on));
      anchor.current = i;
    },
    /** Checks every path in `paths`, or clears them all when they already are. */
    toggleAll: (paths: string[]) => setSelected(toggleSelect(selected, { paths })),
    clear: () => { setSelected(new Set()); anchor.current = null; },
  };
}
