import { useRef } from "react";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { SidebarModel } from "./workspace.sidebar.model.ts";
import { heldOf, holdOrder, type HeldOrder } from "./workspace.sidebar.order.ts";
import type { SidebarPrefs } from "./workspace.sidebar.use.ts";

// The projects pane's wiring of its browser prefs (fold, "+N more", sort) and of the hold that keeps rows still under the pointer.

/** Key in the folded list that means "Temporary & removed" is open (the group is folded unless it is listed). */
export const TEMP_OPEN = "~temp:open";

/** What the hold remembers: the chat order shown, and the doc fields whose change is the owner's own edit. */
export interface HoldState { order: HeldOrder; chatOrder: SidebarDoc["chatOrder"]; pins: string[] }

/**
 * One render of the hold, pure: while `holding`, the model keeps the remembered chat order (rows never move under the
 * pointer); the owner's own order edits (a changed `chatOrder` or chat pins) show at once; otherwise the order is remembered anew.
 */
export function holdStep(prev: HoldState | null, model: SidebarModel, doc: SidebarDoc, holding: boolean): { model: SidebarModel; next: HoldState } {
  const own = prev && (prev.chatOrder !== doc.chatOrder || prev.pins !== doc.pinnedChats);
  if (holding && prev && !own) return { model: holdOrder(model, prev.order), next: prev };
  return { model, next: { order: heldOf(model), chatOrder: doc.chatOrder, pins: doc.pinnedChats } };
}

/** The model with chat rows held still while `holding` (the pointer is over the tree, or a menu is open); see holdStep. */
export function useHeldModel(model: SidebarModel, doc: SidebarDoc, holding: boolean): SidebarModel {
  const held = useRef<HoldState | null>(null);
  const step = holdStep(held.current, model, doc, holding);
  held.current = step.next;
  return step.model;
}

type SetPrefs = (fn: (p: SidebarPrefs) => SidebarPrefs) => void;
const toggled = (list: readonly string[], key: string, on: boolean) => (on ? [...new Set([...list, key])] : list.filter((k) => k !== key));

/** The pane's pref edits: fold a group, open "+N more" of a project, open the temp group, and switch to Manual after a reorder. */
export function prefActions(prefs: SidebarPrefs, setPrefs: SetPrefs) {
  return {
    onFold: (key: string, open: boolean) => setPrefs((p) => ({ ...p, folded: toggled(p.folded, key, !open) })),
    isExpanded: (id: string) => prefs.expanded.includes(id),
    onExpand: (id: string, on: boolean) => setPrefs((p) => ({ ...p, expanded: toggled(p.expanded, id, on) })),
    tempOpen: prefs.folded.includes(TEMP_OPEN),
    toggleTemp: () => setPrefs((p) => ({ ...p, folded: toggled(p.folded, TEMP_OPEN, !p.folded.includes(TEMP_OPEN)) })), // folded by default: "open" is what is stored
    toManual: () => { if (prefs.sort !== "manual") setPrefs((p) => ({ ...p, sort: "manual" })); },
  };
}
