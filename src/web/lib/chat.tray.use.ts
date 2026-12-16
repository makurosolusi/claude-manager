import { useCallback, useEffect, useRef, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { addEntry, readTray, removeEntry, trayItems, trayKey, writeTray, TRAY_NARROW_PX, machineLabel, type TrayEntry, type TrayItem } from "./chat.tray.ts";

/** Frames to wait for the restored chat's message box to mount (the chat loads before it shows one). */
const FOCUS_TRIES = 90;

/** Puts the focus on the message box once it exists. */
function focusWhenReady(composerId: string, tries = FOCUS_TRIES): void {
  const el = document.getElementById(composerId);
  if (el) el.focus();
  else if (tries > 0) requestAnimationFrame(() => focusWhenReady(composerId, tries - 1));
}

/** True below `TRAY_NARROW_PX`; false when server-rendered. */
export function useTrayNarrow(): boolean {
  const query = `(max-width: ${TRAY_NARROW_PX - 1}px)`;
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
};

interface Input {
  /** Every live chat (the recents poll). */
  managers: readonly ManagerRow[];
  /** The chat on screen: it is never in the tray, and the shortcut minimizes it. */
  chat?: string;
  /** Project of the chat on screen. */
  root?: string;
  /** Where a project's chat (or its new-chat page) lives. */
  hrefFor: (root: string | undefined, chat?: string) => string;
  composerId: string;
}

/**
 * The tray's state: remembered in localStorage, newest first. Minimizing puts the chat in the tray and leaves it for the project's
 * new-chat page; restoring takes it out and opens it with the focus in its message box; closing only drops the item (the manager
 * keeps working: nothing here calls the host).
 */
export function useChatTray({ managers, chat, root, hrefFor, composerId }: Input) {
  const [entries, setEntries] = useState<TrayEntry[]>(readTray);
  const [focusId, setFocusId] = useState<string | null>(null);
  const restored = useRef<string | null>(null);
  const update = useCallback((fn: (list: TrayEntry[]) => TrayEntry[]) => setEntries((list) => { const next = fn(list); writeTray(next); return next; }), []);
  // A chat opened any other way (the sidebar, a link) leaves the tray.
  useEffect(() => { if (chat) update((l) => (l.some((e) => e.id === chat) ? removeEntry(l, chat) : l)); }, [chat, update]);
  useEffect(() => {
    if (chat && restored.current === chat) { restored.current = null; focusWhenReady(composerId); }
  }, [chat, composerId]);
  const minimize = useCallback(() => {
    if (!chat || !root) return;
    update((l) => addEntry(l, { id: chat, root, at: new Date().toISOString() }));
    setFocusId(chat);
    location.hash = hrefFor(root);
  }, [chat, root, hrefFor, update]);
  const canMinimize = !!chat && !!root;
  useEffect(() => {
    if (!canMinimize) return;
    const onKey = (e: KeyboardEvent) => { if (trayKey(e, isTyping(e.target))) { e.preventDefault(); minimize(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canMinimize, minimize]);
  const focused = useCallback(() => setFocusId(null), []);
  const items: TrayItem[] = trayItems(entries, managers, Date.now(), machineLabel(), chat);
  return {
    items, focusId, canMinimize, minimize,
    restore: (item: Pick<TrayItem, "id" | "root">) => { restored.current = item.id; update((l) => removeEntry(l, item.id)); location.hash = hrefFor(item.root, item.id); },
    close: (id: string) => update((l) => removeEntry(l, id)),
    focused,
  };
}
