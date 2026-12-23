import { useSyncExternalStore } from "react";
import { readHidden } from "@/lib/workspace.dock.order.ts";
import { DOCK_PREFS_EVENT, readCollapsed, type DockCardId } from "@/lib/workspace.layout.ts";

/** True when the Overview shows card `id` with its body open: docked and open, the card not hidden, not collapsed. Working now unless another is named. */
export const runningWidgetShown = (dockOpen: boolean, hidden: readonly string[], collapsed: readonly string[], id: DockCardId = "now"): boolean =>
  dockOpen && !hidden.includes(id) && !collapsed.includes(id);

const subscribe = (cb: () => void) => {
  addEventListener(DOCK_PREFS_EVENT, cb);
  addEventListener("storage", cb);
  return () => { removeEventListener(DOCK_PREFS_EVENT, cb); removeEventListener("storage", cb); };
};

/** Follows the owner's Customize and collapse choices live; `dockOpen` is the docked dock being open (the drawer is modal, so it never counts). */
export function useWidgetShown(id: DockCardId, dockOpen: boolean): boolean {
  return useSyncExternalStore(subscribe, () => runningWidgetShown(dockOpen, readHidden(), readCollapsed(), id), () => false);
}
