// Telegram text shaping: HTML escaping and splitting to the Bot API size limits. Splitting happens on the raw text and
// measures the escaped length, so a part never grows past the limit once `<>&` become entities (L: split before escaping).

/** Bot API limit of a message text, in characters after entity parsing; we count the escaped HTML to stay safe. */
export const TG_TEXT_MAX = 4096;
/** Bot API limit of a photo caption. */
export const TG_CAPTION_MAX = 1024;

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

/**
 * Splits raw text into parts whose HTML-escaped form is at most `max` long. Breaks at the last newline, else the last
 * space, in the second half of a part; otherwise cuts hard. Empty or whitespace-only text gives no parts.
 */
export function splitText(text: string, max = TG_TEXT_MAX): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest) {
    let n = fitLength(rest, max);
    if (n < rest.length) {
      const head = rest.slice(0, n);
      const at = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(" "));
      if (at > n / 2) n = at;
    }
    const part = rest.slice(0, n).trimEnd();
    if (part) parts.push(part);
    rest = rest.slice(n).trimStart();
  }
  return parts;
}

/** Raw text cut so its escaped form fits `max`, ending in "…" when cut (photo captions). */
export function clipText(text: string, max = TG_CAPTION_MAX): string {
  const t = text.trim();
  if (fitLength(t, max) === t.length) return t;
  return `${t.slice(0, fitLength(t, max - 1)).trimEnd()}…`;
}
