// Telegram text shaping: HTML escaping and the Bot API size limits. Markdown conversion and splitting live in telegram.format.ts.

/** Bot API limit of a message text, in characters after entity parsing. */
export const TG_TEXT_MAX = 4096;
/** Bot API limit of a photo caption. */
export const TG_CAPTION_MAX = 1024;

/**
 * Leads the text of an outbox item that is Markdown to convert (a manager's answer). Everything else is sent escaped, as
 * written, so a node's report or a tool's input can never turn into a link that hides its URL. The mark is a private-use
 * character, so it survives the stored row and the redaction untouched.
 */
export const MD_MARK = "";
/** `text` marked for Markdown conversion. */
export const asMarkdown = (text: string): string => `${MD_MARK}${text}`;

const ENTITIES: Record<string, string> = { "<": "&lt;", ">": "&gt;", "&": "&amp;" };

/** Escapes the three characters Telegram's HTML parse mode requires. */
export const escapeHtml = (text: string): string => text.replace(/[<>&]/g, (c) => ENTITIES[c]!);

const escapedLen = (c: string): number => ENTITIES[c]?.length ?? c.length;

/** Length of the longest prefix of `text` whose escaped form fits `max`, never cutting a surrogate pair. */
function fitLength(text: string, max: number): number {
  let used = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    const step = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length ? 2 : 1;
    const cost = step === 2 ? 2 : escapedLen(text[i]!);
    if (used + cost > max) break;
    used += cost;
    i += step;
  }
  return i;
}

/** Raw text cut so its escaped form fits `max`, ending in "…" when cut (photo captions). */
export function clipText(text: string, max = TG_CAPTION_MAX): string {
  const t = text.trim();
  if (fitLength(t, max) === t.length) return t;
  return `${t.slice(0, fitLength(t, max - 1)).trimEnd()}…`;
}
