import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { DOCK_CARD_IDS, type DockCardId } from "@/lib/workspace.layout.ts";

// Which widgets of the Overview the owner uses (P18). Counted in this browser only and sent nowhere; counting starts with the version
// that brought it, so nothing can be offered before 30 days of use.

export const DOCK_USAGE_KEY = "cm-workspace-dock-usage";
/** Days he used the page with the widget on screen and never touched it. */
export const UNUSED_DAYS = 30;
/** Widgets one opens. The others (what waits, what happened, what runs) are read at a glance, so no click says nothing about them. */
const OPENED: readonly DockCardId[] = ["coming", "people", "browser", "files", "notes", "telegram"];

/** Per widget, the days since it was last opened, and the last day counted. */
export type DockUsage = Partial<Record<DockCardId, { days: number; last: string }>>;

/** He did something on the page on `day` with `shown` on screen. */
export const seenOn = (u: DockUsage, shown: readonly DockCardId[], day: string): DockUsage =>
  ({ ...u, ...Object.fromEntries(shown.filter((id) => OPENED.includes(id) && u[id]?.last !== day).map((id) => [id, { days: (u[id]?.days ?? 0) + 1, last: day }])) });
/** He opened `id`: its count starts again. */
export const openedOn = (u: DockUsage, id: DockCardId, day: string): DockUsage => ({ ...u, [id]: { days: 0, last: day } });
/** The first widget on screen that is worth offering to hide; one he turned on or placed himself (`kept`) never is. */
export const unusedOf = (u: DockUsage, shown: readonly DockCardId[], kept: readonly DockCardId[]): DockCardId | null =>
  shown.find((id) => !kept.includes(id) && OPENED.includes(id) && (u[id]?.days ?? 0) >= UNUSED_DAYS) ?? null;

export function readUsage(): DockUsage {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DOCK_USAGE_KEY) ?? "{}");
    const counts = (v ?? {}) as Record<string, { days?: unknown; last?: unknown } | null>;
    return Object.fromEntries(DOCK_CARD_IDS.flatMap((id) => (typeof counts[id]?.days === "number" && typeof counts[id].last === "string" ? [[id, counts[id]]] : [])));
  } catch { return {}; } // storage blocked or damaged: counting starts again
}
function writeUsage(u: DockUsage): void {
  try { localStorage.setItem(DOCK_USAGE_KEY, JSON.stringify(u)); } catch { /* storage blocked: nothing is counted, so nothing is offered */ }
}

const today = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD on this computer's clock

/** Counts the widgets on screen while he uses the page, and gives the one he never opens. */
export function useUnusedWidget(box: RefObject<HTMLElement | null>, shown: readonly DockCardId[], kept: readonly DockCardId[]): DockCardId | null {
  const [usage, setUsage] = useState(readUsage);
  const now = useRef(shown);
  now.current = shown;
  const change = useCallback((next: (u: DockUsage) => DockUsage) => {
    const before = readUsage(); // another tab counts too
    const after = next(before);
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    writeUsage(after);
    setUsage(after);
  }, []);
  useEffect(() => {
    const el = box.current;
    const sign = () => change((u) => seenOn(u, now.current, today()));
    const open = (e: Event) => {
      const id = (e.target as Element).closest?.("[data-widget]")?.getAttribute("data-widget");
      if (id) change((u) => openedOn(u, id as DockCardId, today()));
    };
    addEventListener("pointerdown", sign, { passive: true });
    addEventListener("keydown", sign, { passive: true });
    el?.addEventListener("click", open, true);
    return () => { removeEventListener("pointerdown", sign); removeEventListener("keydown", sign); el?.removeEventListener("click", open, true); };
  }, [box, change]);
  return unusedOf(usage, shown, kept);
}
