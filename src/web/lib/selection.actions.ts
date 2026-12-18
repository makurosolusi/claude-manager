// What each toolbar action sends, and the copy-on-select setting. Pure; the toolbar does the calls.
import { TASK_BODY_MAX, TASK_TITLE_MAX } from "../../tasks/tasks.types.ts";

/** localStorage key of the copy-on-select preference (per browser). */
export const COPY_ON_SELECT_KEY = "cm-copy-on-select";
/** Title of the note that "Save to Notes" appends to. */
export const CLIPPINGS_TITLE = "Clippings";
/** Window event the toolbar fires to put a quote in the open chat's composer (`detail` is the text to insert). */
export const QUOTE_EVENT = "cm:composer-quote";
/** Most of a selection that goes into a message, a note or a task body. */
export const SELECTION_MAX_CHARS = TASK_BODY_MAX;

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** On unless the owner switched it off; storage that cannot be read keeps the default. */
export function readCopyOnSelect(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(COPY_ON_SELECT_KEY) !== "off"; } catch { return true; }
}

/** Saves the preference; blocked storage only loses the memory. */
export function writeCopyOnSelect(on: boolean, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(COPY_ON_SELECT_KEY, on ? "on" : "off"); } catch { /* storage blocked: the choice holds for this page view only */ }
}

/** The text as a markdown quote: every line behind `> `. */
export const quoteMarkdown = (text: string): string => cut(text, SELECTION_MAX_CHARS).split(/\r?\n/).map((l) => (l ? `> ${l}` : ">")).join("\n");

/** What goes into the composer for Quote: the quote, then a blank line to type under it. */
export const quoteInsert = (text: string): string => `${quoteMarkdown(text)}\n\n`;

/** The message "Ask manager" sends: the quote after "About this:", then the owner's short prompt when there is one. */
export const askMessage = (text: string, prompt: string): string => `About this:\n${quoteMarkdown(text)}${prompt.trim() ? `\n\n${prompt.trim()}` : ""}`;

/** The first non-empty line, cut to the title limit. */
const firstLine = (text: string): string => cut(text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "", TASK_TITLE_MAX);

/** The prefilled New-task form for a selection: the first line as title, the whole text as body. */
export const taskDraft = (text: string): { title: string; body: string } => ({ title: firstLine(text), body: cut(text, TASK_BODY_MAX) });

/** The note a selection becomes (or is appended to): a new "Clippings" note body, or the existing body with the quote added after it. */
export const clippingBody = (text: string, existing?: string): string => {
  const quote = `${quoteMarkdown(text)}\n`;
  return existing?.trim() ? `${existing.replace(/\s+$/, "")}\n\n${quote}` : quote;
};

/** What copying a selection ended in: `ok`, or a quiet note for the owner (never thrown). */
export type CopyResult = { ok: true } | { ok: false; note: string };
export const COPY_FAILED_NOTE = "Could not copy. Select the text and press Ctrl/Cmd+C.";

/** Writes the text to the clipboard; a missing API or a refused write answers with a note instead of throwing. */
export async function copySelection(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined): Promise<CopyResult> {
  if (!clipboard) return { ok: false, note: COPY_FAILED_NOTE };
  try { await clipboard.writeText(text); return { ok: true }; } catch { return { ok: false, note: COPY_FAILED_NOTE }; }
}
