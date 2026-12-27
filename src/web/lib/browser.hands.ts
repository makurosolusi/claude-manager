import type { BrowserCursor } from "../../browser/browser.types.ts";
import { call, ManagersApiError, whyOf } from "./managers.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    // Indonesian on both sides: the question was written so before the page had languages, and its test keeps it.
    gate: (name: string) => `Boleh saya klik ${name || "ini"}?`,
    pointed: (text: string) => (text ? `You pointed at ${text}. Say what to do with it.` : "You pointed at something on the page."),
    changed: "The question just changed, so your answer was not used. This is the new one.",
    onDashboard: "Another agent browser has this dashboard open, so your click cannot be told from the agent's. Close it or take it over, then answer again.",
    unseen: "Your answer was not used yet: another agent browser cannot be checked right now. Press again in a moment.",
    notWaiting: "This question no longer waits for an answer.",
  },
  {
    gate: (name) => `Boleh saya klik ${name || "ini"}?`,
    pointed: (text) => (text ? `Anda menunjuk ${text}. Katakan mau diapakan.` : "Anda menunjuk sesuatu di halaman."),
    changed: "Pertanyaannya baru saja berganti, jadi jawaban tadi tidak dipakai. Ini yang baru.",
    onDashboard: "Ada browser agent lain yang sedang membuka dashboard ini, jadi klik Anda tidak bisa dibedakan dari klik agent. Tutup atau ambil alih browser itu, lalu jawab lagi.",
    unseen: "Jawaban Anda belum dipakai: ada browser agent lain yang belum bisa diperiksa. Tekan lagi sebentar lagi.",
    notWaiting: "Pertanyaan ini sudah tidak menunggu jawaban.",
  },
);

/** The first word of a cursor label (the agent's verb) as the owner reads it; English shows the verb itself. */
const VERBS = words<Record<string, string>>(
  {},
  { click: "klik", dblclick: "klik dua kali", fill: "isi", type: "isi", check: "centang", uncheck: "hapus centang", select: "pilih", hover: "tunjuk" },
);

export const cursorLabel = (label: string): string => {
  const [verb = "", ...rest] = label.split(" ");
  const said = VERBS();
  return Object.hasOwn(said, verb) ? [said[verb], ...rest].join(" ") : label;
};

/** While a question waits, only an action newer than it keeps its cursor: an older one would point at something else. */
export const cursorWhileAsked = (cursor: BrowserCursor | null | undefined, askedAt: number | null): BrowserCursor | null =>
  cursor && (askedAt === null || cursor.at > askedAt) ? cursor : null;

/** Names that delete, in English and Indonesian (with its prefixes): their Yes is drawn as a destructive one. */
const DELETES_RE = /\b(?:delete|remove|erase|(?:meng|di)?hapus(?:kan)?|(?:mem|di)?buang)\b/i;
export const deletes = (name: string): boolean => DELETES_RE.test(name);

/** A question that replaces another in the open view ignores presses this long: a second tap meant for the old one. */
export const SETTLE_MS = 500;

const codeOf = (e: unknown): string | undefined => (e instanceof ManagersApiError ? e.code : undefined);

/** A refused answer or pointing as the owner reads it: our words for a code we know, else the server's sentence without the request. */
export function refusalSay(e: unknown): string {
  const t = SAY();
  const known: Record<string, string> = { "question-changed": t.changed, "agent-on-dashboard": t.onDashboard, "agent-unseen": t.unseen, "not-waiting": t.notWaiting };
  return known[codeOf(e) ?? ""] ?? whyOf(e);
}

/** What stands under a question after an answer did not count. `calm`: nothing is wrong, the question only changed. */
export interface AnswerNote {
  id: string;
  /** The question the answer was for. */
  at: number;
  text: string;
  calm: boolean;
  /** The new question a calm note came to stand under. */
  shownAt?: number;
}

/** An answer still out after this long gets a line saying why. */
export const CHECKING_AFTER_MS = 1000;
/** A question still shown this long after its accepted answer gets its buttons back. */
export const REOPEN_AFTER_MS = 5000;

export const answerNote = (id: string, at: number, e: unknown): AnswerNote => ({ id, at, text: refusalSay(e), calm: codeOf(e) === "question-changed" });

/**
 * The note while it still belongs, the same object unless it changes; never without a waiting question (`at` null).
 * A red note belongs to the question answered, a calm one also to the first question that replaces it.
 */
export function keptNote(note: AnswerNote | null, id: string, at: number | null): AnswerNote | null {
  if (!note || note.id !== id || at === null) return null;
  if (note.shownAt !== undefined) return note.shownAt === at ? note : null;
  if (note.at === at) return note;
  return note.calm ? { ...note, shownAt: at } : null;
}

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
