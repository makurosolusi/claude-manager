import { createContext, useEffect, useState } from "react";

/** localStorage key of the chats column's compact state beside the collapsed projects strip: "compact" or "wide". */
export const CHATS_RAIL_KEY = "cm-workspace-chats-rail";
/** Below this viewport width the projects pane and the chats column collapse on their own. */
export const RAIL_NARROW_PX = 1200;
/** Marks the collapsed pane while its chats column is the compact rail (`has-` on the aside sets the narrow width), and once the saved state was read (the width animates from then on). */
export const RAIL_COMPACT_ATTR = "data-rail-compact";
export const RAIL_READY_ATTR = "data-rail-ready";

const NARROW_QUERY = `(max-width: ${RAIL_NARROW_PX - 1}px)`;

/** Compact unless the owner chose the wide column; unreadable or blocked storage means compact. */
export function readCompact(): boolean {
  try { return localStorage.getItem(CHATS_RAIL_KEY) !== "wide"; } catch { return true; }
}
export function saveCompact(on: boolean): void {
  try { localStorage.setItem(CHATS_RAIL_KEY, on ? "compact" : "wide"); } catch { /* storage blocked: the choice holds for this page view only */ }
}

/** What the chats column needs to know about the collapsed pane around it; without a provider the projects pane is open. */
export interface ChatsRailState { collapsed: boolean; compact: boolean; toggle: () => void }
export const ChatsRailContext = createContext<ChatsRailState>({ collapsed: false, compact: false, toggle: () => {} });

/** True below `RAIL_NARROW_PX`; false when server-rendered. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(NARROW_QUERY);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

/**
 * The compact state of the chats column, remembered on this machine and read after the first paint. A narrow viewport is compact
 * until the owner says otherwise there; that choice is not saved, so a window dragged narrow never overwrites the one made on a
 * wide screen. `ready` flips once the saved state was read (the width animates from then on, never from the default to it).
 */
export function useChatsRail() {
  const [saved, setSaved] = useState(true);
  const [session, setSession] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const narrow = useNarrow();
  useEffect(() => {
    setSaved(readCompact());
    const t = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(t);
  }, []);
  useEffect(() => { if (!narrow) setSession(null); }, [narrow]);
  const compact = narrow ? session ?? true : saved;
  const set = (on: boolean) => { if (narrow) setSession(on); else { setSaved(on); saveCompact(on); } };
  return { compact, ready, narrow, set, toggle: () => set(!compact) };
}
