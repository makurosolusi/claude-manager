import type { BrowserCursor } from "../../browser/browser.types.ts";
import { call } from "./managers.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    // Indonesian on both sides: the question was written so before the page had languages, and its test keeps it.
    gate: (name: string) => `Boleh saya klik ${name || "ini"}?`,
    pointed: (text: string) => (text ? `You pointed at ${text}. Say what to do with it.` : "You pointed at something on the page."),
  },
  {
    gate: (name) => `Boleh saya klik ${name || "ini"}?`,
    pointed: (text) => (text ? `Anda menunjuk ${text}. Katakan mau diapakan.` : "Anda menunjuk sesuatu di halaman."),
  },
);

// T-857: the manager's hands on the live view: where its cursor sits on the canvas, the owner pointing at an element
// (Alt-click or the Point toggle), and the owner's Yes/No to an action the agent's command held.

const SESSIONS = "/api/browser/sessions";
type Rect = { left: number; top: number; width: number; height: number };

/** The cursor's tip (the element's centre) and the element's ring, in the overlay's pixels; null without a picture. */
export interface CursorSpot {
  x: number;
  y: number;
  ring: Rect;
}

/**
 * Maps the element box (page CSS pixels, the frame's w×h) onto the canvas as drawn (`canvas`, client pixels) and makes it
 * relative to the overlay's box (`origin`). The tip stays inside the picture when the element is scrolled out of view.
 */
export function cursorSpot(box: Pick<BrowserCursor, "x" | "y" | "w" | "h">, frame: { w: number; h: number } | null, canvas: Rect, origin: { left: number; top: number }): CursorSpot | null {
  if (!frame || frame.w <= 0 || frame.h <= 0 || canvas.width <= 0 || canvas.height <= 0) return null;
  const sx = canvas.width / frame.w;
  const sy = canvas.height / frame.h;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const left = canvas.left - origin.left;
  const top = canvas.top - origin.top;
  return {
    x: left + clamp((box.x + box.w / 2) * sx, 0, canvas.width),
    y: top + clamp((box.y + box.h / 2) * sy, 0, canvas.height),
    ring: { left: left + box.x * sx, top: top + box.y * sy, width: box.w * sx, height: box.h * sy },
  };
}

/** How long the cursor stays after the agent's last action on an element. */
export const CURSOR_SHOW_MS = 6000;
/** True while the cursor of that action is recent enough to draw. */
export const cursorFresh = (c: Pick<BrowserCursor, "at"> | null | undefined, now: number): boolean => !!c && now - c.at <= CURSOR_SHOW_MS;

/** The gate question in the owner's language. */
export const gateQuestion = (name: string): string => SAY().gate(name);

/** True for a click the owner means as pointing: the Point toggle is on, or Alt is held. */
export const isPointClick = (pointing: boolean, e: { altKey: boolean; button: number }): boolean => e.button === 0 && (pointing || e.altKey);

/** "Owner points at" as the page shows it after the server found the element. */
export const pointedLine = (text: string): string => SAY().pointed(text);

export const postPoint = (id: string, x: number, y: number) => call<{ pointed: { text: string; at: number } }>("POST", `${SESSIONS}/${encodeURIComponent(id)}/point`, { x, y });
/** `at`: when the question the owner answers was asked, so the answer cannot land on a newer one. */
export const postGate = (id: string, allow: boolean, at: number) => call<{ gate: { verb: string; answer: string | null } }>("POST", `${SESSIONS}/${encodeURIComponent(id)}/gate`, { allow, at });
