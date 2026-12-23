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

/** Off unless the owner switched it on: selecting text never replaces what he copied. Storage that cannot be read keeps the default. */
export function readCopyOnSelect(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(COPY_ON_SELECT_KEY) === "on"; } catch { return false; }
}

/** Saves the preference; blocked storage only loses the memory. */
export function writeCopyOnSelect(on: boolean, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(COPY_ON_SELECT_KEY, on ? "on" : "off"); } catch { /* storage blocked: the choice holds for this page view only */ }
}

/** The text as a markdown quote: every line behind `> `. */
export const quoteMarkdown = (text: string): string => cut(text, SELECTION_MAX_CHARS).split(/\r\n|[\n\r\p{Zl}\p{Zp}]/u).map((l) => (l ? `> ${l}` : ">")).join("\n");

/** What goes into the composer for Quote: the quote (after `intro`, a line that says what it is), then a blank line to type under it. */
export const quoteInsert = (text: string, intro?: string): string => `${intro ? `${intro}\n` : ""}${quoteMarkdown(text)}\n\n`;

/** First line of a quote taken from the chat itself: its sent message links back to that place. */
export const CHAT_QUOTE_INTRO = "About this part of our chat:";
/** The message "Ask about this" sends: `intro`, the quote, then the owner's question when there is one. */
export const askMessage = (text: string, prompt: string, intro = "About this:"): string => `${intro}\n${quoteMarkdown(text)}${prompt.trim() ? `\n\n${prompt.trim()}` : ""}`;

/** Characters of the quoted line a link back looks for. */
const FIND_MAX = 160;
/** A sent message that starts with a quote from the chat: the quoted text, the line of it to look for, and the rest; null for any other message. */
export function splitQuote(message: string): { quote: string; find: string; rest: string } | null {
  if (!message.startsWith(`${CHAT_QUOTE_INTRO}\n>`)) return null;
  const lines = message.slice(CHAT_QUOTE_INTRO.length + 1).split("\n");
  const end = lines.findIndex((l) => !l.startsWith(">"));
  const quoted = (end < 0 ? lines : lines.slice(0, end)).map((l) => l.replace(/^> ?/, ""));
  const find = quoted.reduce((a, b) => (b.trim().length > a.length ? b.trim() : a), "");
  if (!find) return null;
  return { quote: quoted.join("\n").trim(), find: [...find].slice(0, FIND_MAX).join(""), rest: end < 0 ? "" : lines.slice(end).join("\n").trim() };
}

/** The first non-empty line, cut to the title limit. */
const firstLine = (text: string): string => cut(text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "", TASK_TITLE_MAX);

/** The prefilled New-task form for a selection: the first line as title, the whole text as body. */
export const taskDraft = (text: string): { title: string; body: string } => ({ title: firstLine(text), body: cut(text, TASK_BODY_MAX) });

/** The note a selection becomes (or is appended to): a new "Clippings" note body, or the existing body with the quote added after it. */
export const clippingBody = (text: string, existing?: string, sourceLine?: string): string => {
  const quote = `${sourceLine ? `${sourceLine}\n\n` : ""}${quoteMarkdown(text)}\n`;
  return existing?.trim() ? `${existing.replace(/\s+$/, "")}\n\n${quote}` : quote;
};

const pad = (n: number): string => String(n).padStart(2, "0");

/** The small line above a clip: where it came from (chat, preview), the project's folder name and the local time, in italics. */
export function clipSourceLine(source: string, project: string, at: Date, globalProject = "_global"): string {
  const name = project === globalProject ? "global" : project.split(/[\\/]/).filter(Boolean).pop() ?? project;
  const when = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return `_${[source || "page", name, when].join(" · ")}_`;
}

/** What copying a selection ended in: `ok`, or a quiet note for the owner (never thrown). */
export type CopyResult = { ok: true } | { ok: false; note: string };
export const COPY_FAILED_NOTE = "Could not copy. Select the text and press Ctrl/Cmd+C.";

/** Writes the text to the clipboard; a missing API or a refused write answers with a note instead of throwing. */
export async function copySelection(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined): Promise<CopyResult> {
  if (!clipboard) return { ok: false, note: COPY_FAILED_NOTE };
  try { await clipboard.writeText(text); return { ok: true }; } catch { return { ok: false, note: COPY_FAILED_NOTE }; }
}
