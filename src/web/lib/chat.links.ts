/** One piece of message text: plain text, or a link (`label` is what the owner reads; `url` is the safe, normalised address). */
export type LinkPart = { kind: "text"; text: string } | { kind: "link"; url: string; label: string };

/** Most inline image previews one message shows. */
export const MAX_PREVIEWS = 4;
const SAFE_PROTOCOLS = new Set(["http:", "https:"]);
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg)$/i;
// `[label](url)` (one level of parentheses inside the url) or a bare http(s) address.
const LINK = /\[([^\]\n]{1,300})\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)|https?:\/\/[^\s<>"'`[\]]+/gi;
// Sentence punctuation that follows a bare address without belonging to it.
const TRAILING = /[.,;:!?'"*_~]$/;

/** The normalised address when `raw` is an http(s) URL; null for any other scheme (javascript:, data:, file:, vbscript:...) or a malformed one. */
export function safeUrl(raw: string): string | null {
  if (/[\s\u0000-\u001f]/.test(raw)) return null;
  try {
    const u = new URL(raw);
    return SAFE_PROTOCOLS.has(u.protocol) && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

/** True for an address whose path ends in an image extension. */
export function isImageUrl(url: string): boolean {
  try {
    return IMAGE_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** A bare match without the punctuation that ends the sentence and a closing parenthesis it never opened. */
function trimBare(m: string): string {
  let s = m;
  for (;;) {
    if (TRAILING.test(s)) s = s.slice(0, -1);
    else if (s.endsWith(")") && s.split(")").length > s.split("(").length) s = s.slice(0, -1);
    else return s;
  }
}

/** Splits text into text and link parts. Unsafe or malformed addresses stay text; nothing is ever interpreted as markup. */
export function linkify(text: string): LinkPart[] {
  const out: LinkPart[] = [];
  let last = 0;
  const pushText = (to: number) => { if (to > last) out.push({ kind: "text", text: text.slice(last, to) }); };
  for (const m of text.matchAll(LINK)) {
    const start = m.index;
    if (m[1] !== undefined) {
      const url = safeUrl(m[2]!);
      if (!url) continue;
      pushText(start);
      out.push({ kind: "link", url, label: m[1] });
      last = start + m[0].length;
    } else {
      const bare = trimBare(m[0]);
      const url = safeUrl(bare);
      if (!url) continue;
      pushText(start);
      out.push({ kind: "link", url, label: bare });
      last = start + bare.length;
    }
  }
  pushText(text.length);
  return out;
}

/** The distinct image addresses in link parts, at most MAX_PREVIEWS. */
export function imageUrls(parts: readonly LinkPart[]): string[] {
  const urls = parts.flatMap((p) => (p.kind === "link" && isImageUrl(p.url) ? [p.url] : []));
  return [...new Set(urls)].slice(0, MAX_PREVIEWS);
}
