import { useCallback, useEffect, useRef, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { placeOf } from "./workspace.sidebar.keys.ts";
import { addEntry, machineLabel, readTray, removeEntry, trayItems, trayKey, writeTray, type TrayEntry, type TrayItem } from "./workspace.tray.ts";

/** Frames to wait for the restored chat's message box to mount (the chat loads before it shows one). */
const FOCUS_TRIES = 90;
/** Puts the focus on the message box once it exists. */
function focusWhenReady(composerId: string, tries = FOCUS_TRIES): void {
  const el = document.getElementById(composerId);
  if (el) el.focus();
  else if (tries > 0) requestAnimationFrame(() => focusWhenReady(composerId, tries - 1));
}

interface Input {
  /** Every live chat. */
  managers: readonly ManagerRow[];
  /** The chat on screen: it is never among the minimized ones, and the shortcut minimizes it. */
  chat?: string;
  /** Project of the chat on screen. */
  root?: string;
  /** Where a project's chat (or its new-chat page) lives. */
  hrefFor: (root: string, chat?: string) => string;
  composerId: string;
}

/**
 * The minimized chats: remembered in this browser, newest first. Minimizing leaves the chat for the project's new-chat page; restoring
 * opens it with the focus in its message box; closing only drops the item (the manager keeps working: nothing here calls the host).
 */
export function useChatTray({ managers, chat, root, hrefFor, composerId }: Input) {
  const [entries, setEntries] = useState<TrayEntry[]>(readTray);
  const [focusId, setFocusId] = useState<string | null>(null);
  const restored = useRef<string | null>(null);
  const update = useCallback((fn: (list: TrayEntry[]) => TrayEntry[]) => setEntries((list) => { const next = fn(list); writeTray(next); return next; }), []);
  // A chat opened any other way (the sidebar, a link) is minimized no more.
  useEffect(() => { if (chat) update((l) => (l.some((e) => e.id === chat) ? removeEntry(l, chat) : l)); }, [chat, update]);
  useEffect(() => { if (chat && restored.current === chat) { restored.current = null; focusWhenReady(composerId); } }, [chat, composerId]);
  const can = !!chat && !!root && managers.some((m) => m.id === chat);
  const minimize = () => {
    if (!chat || !root) return;
    update((l) => addEntry(l, { id: chat, root, at: new Date().toISOString() }));
    setFocusId(chat);
    location.hash = hrefFor(root);
  };
  const act = useRef(minimize);
  act.current = minimize;
  useEffect(() => {
    if (!can) return;
    const onKey = (e: KeyboardEvent) => { if (trayKey(e, placeOf(e.target as HTMLElement | null, document.body).editable) && !document.querySelector("dialog[open]")) { e.preventDefault(); act.current(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [can]);
  const focused = useCallback(() => setFocusId(null), []);
  return {
    items: trayItems(entries, managers, Date.now(), machineLabel(), chat), focusId, focused,
    /** Absent: nothing on screen to put away. */
    minimize: can ? minimize : undefined,
    restore: (item: Pick<TrayItem, "id" | "root">) => { restored.current = item.id; update((l) => removeEntry(l, item.id)); location.hash = hrefFor(item.root, item.id); },
    close: (id: string) => update((l) => removeEntry(l, id)),
  };
}
