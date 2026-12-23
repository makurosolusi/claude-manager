import { useRef } from "react";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { SidebarModel } from "./workspace.sidebar.model.ts";
import { heldOf, holdOrder, type HeldOrder } from "./workspace.sidebar.order.ts";
import type { SidebarPrefs } from "./workspace.sidebar.use.ts";

// The projects pane's wiring of its browser prefs (folds, sort) and of the hold that keeps rows still under the pointer.

/** Key in the folded list that means "Temporary & removed" is open (the group is folded unless it is listed). */
export const TEMP_OPEN = "~temp:open";
/** Key in the folded list that means he folded "Others" of a group ("" = Ungrouped): it is open until then. */
export const othersKey = (group: string): string => `~others:closed:${group}`;
/** Keys in the folded list of his choice about the chats under a project; without one they show only under the project he is in. */
export const chatsKey = (project: string, open: boolean): string => `~chats:${open ? "open" : "closed"}:${project}`;

/** The doc fields whose change is the owner's own edit of where rows are. */
const PLACES = ["order", "chatOrder", "pins", "pinnedChats", "member", "groups"] as const;
/** What the hold remembers: the order shown, and what he had chosen then (`view`: his sort, search and filters). */
export interface HoldState { order: HeldOrder; doc: SidebarDoc; view: string }

/**
 * One render of the hold, pure: while `holding`, the model keeps the remembered order (rows never move under the pointer); the
 * owner's own moves, pins, sort, search and filters show at once; otherwise the order is remembered anew.
 */
export function holdStep(prev: HoldState | null, model: SidebarModel, doc: SidebarDoc, holding: boolean, view = ""): { model: SidebarModel; next: HoldState } {
  const own = prev && (prev.view !== view || PLACES.some((k) => prev.doc[k] !== doc[k]));
  if (holding && prev && !own) return { model: holdOrder(model, prev.order), next: prev };
  return { model, next: { order: heldOf(model), doc, view } };
}

/** The model with its rows held still while `holding` (the pointer is over the sidebar, or a menu is open); see holdStep. */
export function useHeldModel(model: SidebarModel, doc: SidebarDoc, holding: boolean, view: string): SidebarModel {
  const held = useRef<HoldState | null>(null);
  const step = holdStep(held.current, model, doc, holding, view);
  held.current = step.next;
  return step.model;
}

type SetPrefs = (fn: (p: SidebarPrefs) => SidebarPrefs) => void;
const toggled = (list: readonly string[], key: string, on: boolean) => (on ? [...new Set([...list, key])] : list.filter((k) => k !== key));

/** The pane's pref edits: fold a group, open its "Others", open the temp group, and switch to his own order after a move. */
export function prefActions(prefs: SidebarPrefs, setPrefs: SetPrefs) {
  return {
    onFold: (key: string, open: boolean) => setPrefs((p) => ({ ...p, folded: toggled(p.folded, key, !open) })),
    othersOpen: (group: string) => !prefs.folded.includes(othersKey(group)),
    onOthers: (group: string, open: boolean) => setPrefs((p) => ({ ...p, folded: toggled(p.folded, othersKey(group), !open) })),
    chatsOpen: (project: string, selected: boolean) => prefs.folded.includes(chatsKey(project, true)) || (selected && !prefs.folded.includes(chatsKey(project, false))),
    onChats: (project: string, open: boolean) => setPrefs((p) => ({ ...p, folded: [...p.folded.filter((k) => k !== chatsKey(project, !open) && k !== chatsKey(project, open)), chatsKey(project, open)] })),
    tempOpen: prefs.folded.includes(TEMP_OPEN),
    toggleTemp: () => setPrefs((p) => ({ ...p, folded: toggled(p.folded, TEMP_OPEN, !p.folded.includes(TEMP_OPEN)) })), // folded by default: "open" is what is stored
    toManual: () => { if (prefs.sort !== "manual") setPrefs((p) => ({ ...p, sort: "manual" })); },
  };
}
