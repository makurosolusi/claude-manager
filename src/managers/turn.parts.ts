import { withoutBriefing } from "../control/message.mark.ts";
import { quietNotes, shownNote } from "../web/lib/chat.system.ts";

// Who wrote which part of a user turn, for showing it only. The host joins its notes and the owner's words into the one text Claude Code
// gets and stores; the text alone cannot say where one ends (a note may hold a blank line, his words may look like a note), so the host
// keeps the place beside it. Nothing here is an order or a permission: those read the delivered text (policy.orders.*, owner.words.ts).

/** Offsets into the delivered text, in characters. */
export interface TurnParts {
  /** Length of the whole text: offsets are used only on exactly that text. */
  len: number;
  /** What the app put before the first message of a chat (who it is, its features…), with the blank line after it. */
  brief?: [from: number, to: number];
  /** Where the message starts, after the app's notes; absent when the whole turn is the app's. */
  at?: number;
  /** The message came from the owner's own page or start, whatever it looks like. */
  his?: true;
}

/** The last `chars` characters of a turn are its message; `his` = the owner's own words. */
export interface TurnTail { chars: number; his?: true }

/** What a reader that keeps only so many characters puts after them. */
const CUT_MARK = "...";

/** `text` split at its recorded parts; in one piece, less the app's briefing, without them or when they are of another text. */
function split(text: string, parts: TurnParts | undefined, cutAt: number | undefined): { note: string; text: string; his: boolean } {
  const start = parts ? parts.at ?? parts.brief?.[1] ?? 0 : 0;
  const whole = parts?.len === text.length;
  const cut = !!parts && cutAt !== undefined && parts.len > cutAt && text.length === cutAt + CUT_MARK.length && start < cutAt;
  if (!parts || (!whole && !cut)) return { note: "", text: withoutBriefing(text), his: false };
  const [from, to] = parts.brief ?? [0, 0];
  if (parts.at === undefined) return { note: "", text: text.slice(0, from) + text.slice(to), his: false };
  return { note: (text.slice(0, from) + text.slice(to, parts.at)).trim(), text: text.slice(parts.at), his: parts.his === true };
}

/**
 * The user message `m` as the chat draws it: the app's notes that went ahead of it as messages of their own (each note only for the manager
 * apart, then the rest), then what was written, `own` when that is the owner's whatever it looks like. `cutAt`: the reader keeps only so many characters.
 */
export function turnMessages<T extends { id: string; text: string; images?: unknown }>(m: T, parts?: TurnParts, cutAt?: number): (T & { own?: true })[] {
  const s = split(m.text, parts, cutAt);
  const note = s.note && shownNote(s.note);
  const quiet = quietNotes(s.note).map((text, i) => ({ ...m, id: `${m.id}:auto${i}`, text, images: undefined }));
  return [...quiet, ...(note ? [{ ...m, id: `${m.id}:note`, text: note, images: undefined }] : []),{ ...m, text: s.text, ...(s.his ? { own: true as const } : {}) }];
}
