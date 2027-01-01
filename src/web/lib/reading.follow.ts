// What the chat needs to go along with the voice: the passage being read (told by the message that is read, reading.mark.tsx) and whether
// he asked to be brought to it. The chat's own scroll does the moving (stick.bottom.use.ts with stick.voice.ts).

export interface Passage {
  /** The clip that reads it, and the turn, manager and message it belongs to. */
  id: string;
  turn?: string;
  managerId?: string;
  msgId: string;
  /** The message on the page. */
  row: HTMLElement;
  /** Where the sentence is drawn now; null when it was not found in the message. */
  at: () => DOMRect | null;
}

let passage: Passage | null = null;
/** What he asked to see: one of these messages, or whatever is read. */
let asked: readonly string[] | "any" | null = null;
const moved = new Set<() => void>();
const asks = new Set<() => void>();

export const getPassage = (): Passage | null => passage;
export function setPassage(p: Passage): void { passage = p; moved.forEach((f) => f()); }
/** `f` runs for each new passage, and when he asks for the one being read. */
export const onPassage = (f: () => void) => { moved.add(f); return () => { moved.delete(f); }; };
/** `f` runs when he asks to be brought to what is read. */
export const onPassageAsked = (f: () => void) => { asks.add(f); return () => { asks.delete(f); }; };

/** He wants to see what is read (of these messages): the chat goes there, now or as soon as it is read on the page. */
export function askPassage(of: readonly string[] | "any" = "any"): void { asked = of; asks.forEach((f) => f()); moved.forEach((f) => f()); }
/** True once, when he asked for this message. */
export function takeAsk(msgId: string): boolean {
  if (asked === null || (asked !== "any" && !asked.includes(msgId))) return false;
  asked = null;
  return true;
}
export const dropAsk = (): void => { asked = null; };

/** Test hook. */
export function resetPassage(): void { passage = null; asked = null; }
