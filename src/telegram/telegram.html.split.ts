// Splitting Telegram HTML after conversion: a part never ends inside a tag, and the tags open at a break are closed there
// and reopened at the start of the next part. Length counts what the owner sees (tags excluded, an entity counts one).

/** Tags, entities, or one code point. */
const TOKEN_RE = /<\/?[a-z-]+(?:\s[^>]*)?>|&(?:#\d+|[a-z]+);|[\s\S]/gu;
const tokens = (html: string): string[] => html.match(TOKEN_RE) ?? [];
const isTag = (t: string): boolean => t.length > 1 && t[0] === "<";
const isEntity = (t: string): boolean => t.length > 1 && t[0] === "&";
/** What a token adds to the visible length. */
const weight = (t: string): number => (isTag(t) ? 0 : isEntity(t) ? 1 : t.length);
const tagName = (t: string): string => /^<\/?([a-z-]+)/.exec(t)![1]!;

/** Length of `html` as Telegram counts it: tags excluded, entities decoded. */
export const visibleLength = (html: string): number => tokens(html).reduce((n, t) => n + weight(t), 0);

const closers = (stack: string[]): string => [...stack].reverse().map((t) => `</${tagName(t)}>`).join("");

function advance(stack: string[], t: string): void {
  if (!isTag(t)) return;
  if (t[1] === "/") stack.pop();
  else stack.push(t);
}

interface Cut { at: number; stack: string[]; len: number }

/**
 * Splits balanced Telegram HTML into parts of at most `max` visible characters, each balanced on its own. Breaks at the
 * last newline, else the last space, in the second half of a part; otherwise cuts hard.
 */
export function splitHtml(html: string, max: number): string[] {
  const all = tokens(html);
  const parts: string[] = [];
  let start = 0;
  let prefix = "";
  let open: string[] = [];
  while (start < all.length) {
    const stack = [...open];
    let len = 0;
    let i = start;
    let nl: Cut | null = null;
    let sp: Cut | null = null;
    for (; i < all.length; i++) {
      const t = all[i]!;
      if (len + weight(t) > max) break;
      len += weight(t);
      advance(stack, t);
      if (t === "\n") nl = { at: i, stack: [...stack], len };
      else if (t === " ") sp = { at: i, stack: [...stack], len };
    }
    if (i === start && i < all.length) {
      // One token wider than `max` (an emoji at max 1): take it whole, so the loop always moves on.
      len += weight(all[i]!);
      advance(stack, all[i]!);
      i++;
    }
    if (i >= all.length) {
      parts.push(prefix + all.slice(start).join(""));
      break;
    }
    const cut = [nl, sp].find((c) => c && c.len > max / 2) ?? { at: i, stack: [...stack], len };
    const body = all.slice(start, cut.at).join("");
    if (visibleLength(body)) parts.push(prefix + body + closers(cut.stack));
    prefix = cut.stack.join("");
    open = cut.stack;
    start = cut.at === i ? i : cut.at + 1; // a break on whitespace drops that one character
  }
  return parts.filter((p) => visibleLength(p) > 0);
}

/** Tags and entities removed, as the owner would read it: links as "text (url)", entities decoded. */
export function stripHtml(html: string): string {
  return html
    .replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, (_m, u: string, t: string) => (t === u ? t : `${t} (${u})`))
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}
