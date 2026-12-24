import type { BrowserSession } from "./browser.view.ts";
import { placeLabel } from "./browser.labels.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ blank: "Blank page" }, { blank: "Halaman kosong" });

// What a Live card says beyond the status: the page title and place, who drives it and how long it has been open.

const SEC = 1000;
const MIN = 60;
const pad = (n: number) => String(n).padStart(2, "0");

/** A ticking clock of how long a session has been open: "0:42", "12:04", "1:05:09"; negatives clamp to "0:00". */
export function elapsedText(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / SEC);
  const h = Math.floor(s / (MIN * MIN));
  const m = Math.floor(s / MIN) % MIN;
  return h > 0 ? `${h}:${pad(m)}:${pad(s % MIN)}` : `${m}:${pad(s % MIN)}`;
}

/** The manager driving a live session: the one that opened it, else the agent attached to your browser; null for your own. */
export const liveDriverId = (s: Pick<BrowserSession, "owner" | "attached" | "chat">): string | null => s.chat ?? s.owner.callerId ?? s.attached?.callerId ?? null;

/** The card's headline: the page title, else where the page is, else "Blank page". */
export const liveTitle = (s: Pick<BrowserSession, "title" | "url">): string => s.title?.trim() || placeLabel(s.url) || SAY().blank;
