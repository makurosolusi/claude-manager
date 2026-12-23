import { useSyncExternalStore } from "react";
import { readHidden } from "@/lib/workspace.dock.order.ts";
import { DOCK_PREFS_EVENT, readCollapsed } from "@/lib/workspace.layout.ts";

/** True when the Overview says who works, with its body open: docked and open, Working now not hidden, not collapsed. */
export const runningWidgetShown = (dockOpen: boolean, hidden: readonly string[], collapsed: readonly string[]): boolean =>
  dockOpen && !hidden.includes("now") && !collapsed.includes("now");

const subscribe = (cb: () => void) => {
  addEventListener(DOCK_PREFS_EVENT, cb);
  addEventListener("storage", cb);
  return () => { removeEventListener(DOCK_PREFS_EVENT, cb); removeEventListener("storage", cb); };
};

/** Follows the owner's Customize and collapse choices live; `dockOpen` is the docked dock being open (the drawer is modal, so it never counts). */
export function useRunningWidgetShown(dockOpen: boolean): boolean {
  return useSyncExternalStore(subscribe, () => runningWidgetShown(dockOpen, readHidden(), readCollapsed()), () => false);
}
