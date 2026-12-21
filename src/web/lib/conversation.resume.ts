import { CONV_SAY } from "@/lib/conversation.vad.ts";

// Conversation mode across a page reload (T-823): the browser needs a click to open the mic and play sound, so a reload can't carry the
// conversation on by itself. This tab remembers (sessionStorage) when the conversation of a chat was last on; after a reload within
// RESUME_MS the chat offers one click to resume it. Only the owner's deliberate end (the button, Esc, the end words) forgets it.

/** How long after it was last on a conversation is offered again. */
export const RESUME_MS = 10 * 60_000;
export const resumeKey = (managerId: string): string => `conversation.on.${managerId}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const session = (): Store | null => (typeof sessionStorage === "undefined" ? null : sessionStorage);

/** The conversation of this chat is on at `now`. */
export function rememberOn(managerId: string, now = Date.now(), store = session()): void {
  try { store?.setItem(resumeKey(managerId), String(now)); }
  catch (e) { console.warn(`conversation: could not remember it was on: ${(e as Error).message}`); }
}

export function forgetOn(managerId: string, store = session()): void {
  try { store?.removeItem(resumeKey(managerId)); }
  catch (e) { console.warn(`conversation: could not forget it was on: ${(e as Error).message}`); }
}

/** Milliseconds the resume offer still stands; 0 when there is none (never on, ended on purpose, too long ago, unreadable). */
export function resumeLeft(managerId: string, now = Date.now(), store = session()): number {
  let raw: string | null = null;
  try { raw = store?.getItem(resumeKey(managerId)) ?? null; }
  catch (e) { console.warn(`conversation: could not read whether it was on: ${(e as Error).message}`); }
  const at = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(at) || at > now) return 0;
  return Math.max(0, at + RESUME_MS - now);
}

/** The owner ended it on purpose (the button, Esc, the end words), not a reload, a hidden tab or an error. */
export const endedOnPurpose = (note: string | null): boolean => note === CONV_SAY.stopped || note === CONV_SAY.words;
