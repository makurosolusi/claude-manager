import { useCallback, useEffect, useState } from "react";
import { useManagersSocket } from "./use.managers.ts";

// "Show the owner": a manager offers a spot on this dashboard with a live frame `{ type: "show", id, path, focus, label, by, at }`
// (host verb `ui.show`). A visible tab asks the owner first; nothing navigates until he clicks Show me.

export interface ShowOffer { type: "show"; id: string; path: string; focus?: string; label: string; by: string; at: number }

/** Same rule as the host: a dashboard hash route, never an external URL. */
const PATH_RE = /^\/[a-z0-9/_-]*$/;
const FOCUS_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
/** How long the offer stays before it closes by itself. */
export const SHOW_TOAST_MS = 30_000;
/** How long the stub waits for the element to render after navigating. */
const FIND_WAIT_MS = 3000;
const FIND_STEP_MS = 100;
const OUTLINE_MS = 2000;

/** The offer when the frame is well formed (path and focus checked again here), else null. */
export function offerOf(ev: unknown): ShowOffer | null {
  const o = ev as Partial<ShowOffer> | null;
  if (!o || o.type !== "show" || typeof o.id !== "string" || typeof o.label !== "string" || typeof o.by !== "string") return null;
  if (typeof o.path !== "string" || !PATH_RE.test(o.path) || o.path.startsWith("//")) return null;
  if (o.focus !== undefined && (typeof o.focus !== "string" || !FOCUS_RE.test(o.focus))) return null;
  return o as ShowOffer;
}

/** The hash the owner goes to: `#<path>?focus=<focus>`. */
export const showHref = (o: Pick<ShowOffer, "path" | "focus">): string => `#${o.path}${o.focus ? `?focus=${encodeURIComponent(o.focus)}` : ""}`;

// TODO(T-722): switch to `spotlight()` from src/web/lib/spotlight.ts once it lands on main (another coder is adding it).
/** Minimal stand-in for spotlight: waits for the element, scrolls it into view and outlines it briefly; false when it never shows. */
export async function spotlight(id: string): Promise<boolean> {
  for (let waited = 0; waited <= FIND_WAIT_MS; waited += FIND_STEP_MS) {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      const [outline, offset] = [el.style.outline, el.style.outlineOffset];
      el.style.outline = "2px solid var(--color-ring, currentColor)";
      el.style.outlineOffset = "2px";
      setTimeout(() => { el.style.outline = outline; el.style.outlineOffset = offset; }, OUTLINE_MS);
      return true;
    }
    await new Promise((r) => setTimeout(r, FIND_STEP_MS));
  }
  return false;
}

/** Goes to the offered spot: the owner clicked Show me. */
export function goTo(o: ShowOffer, d: { navigate?: (hash: string) => void; spot?: (id: string) => Promise<boolean> } = {}): void {
  (d.navigate ?? ((h) => { location.hash = h; }))(showHref(o));
  if (o.focus) void (d.spot ?? spotlight)(o.focus);
}

/** Listens for offers for the whole app; only a visible tab shows one (the newest replaces an older one). */
export function useShowOffers(): { offer: ShowOffer | null; close: () => void } {
  const socket = useManagersSocket();
  const [offer, setOffer] = useState<ShowOffer | null>(null);
  const close = useCallback(() => setOffer(null), []);
  useEffect(() => socket.on("show", (ev: unknown) => {
    const o = offerOf(ev);
    if (o && document.visibilityState === "visible") setOffer(o);
  }), [socket]);
  return { offer, close };
}
