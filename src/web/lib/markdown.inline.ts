// Inline markdown tokens (`code`, **bold**, *italic*, [text](http(s) url)) found in one pass. Pure and linear: every
// delimiter search resumes where the last one stopped, so unclosed `[`, `**` or a run of links cannot make it quadratic.

export type InlineToken =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong"; v: string }
  | { t: "em"; v: string }
  | { t: "link"; v: string; href: string };

/** Longest text parsed for markup in one inline run; the rest is shown as plain text. */
export const INLINE_MAX = 10_000;
/** Longest link target read; a longer one is left as text. */
export const URL_MAX = 2_048;

/** `indexOf(token, from)` for a `from` that only grows: the last hit is reused until passed, a miss is final. */
function finder(s: string, token: string): (from: number) => number {
  let at = -2;
  return (from) => {
    if (at === -1 || at >= from) return at;
    at = s.indexOf(token, from);
    return at;
  };
}

const SPACE = /\s/;

/** End (index of the closing `)`) of an http(s) (with `jump`, also `#/`) link target starting at `start`, with balanced parentheses inside; -1 if none. */
function urlEnd(s: string, start: number, jump: boolean): number {
  if (!s.startsWith("http://", start) && !s.startsWith("https://", start) && !(jump && s.startsWith("#/", start))) return -1;
  let depth = 0;
  for (let k = start, end = Math.min(s.length, start + URL_MAX); k < end; k++) {
    const c = s[k]!;
    if (SPACE.test(c)) return -1;
    if (c === "(") depth++;
    else if (c === ")") { if (depth === 0) return k; depth--; }
  }
  return -1;
}

/** The inline tokens of `input`; text past INLINE_MAX is one plain text token. `jump` also reads `[text](#/page)` links. */
export function inlineTokens(input: string, jump = false): InlineToken[] {
  const s = input.length > INLINE_MAX ? input.slice(0, INLINE_MAX) : input;
  const out: InlineToken[] = [];
  const tick = finder(s, "`");
  const star2 = finder(s, "**");
  const star = finder(s, "*");
  const bracket = finder(s, "]");
  const paren = finder(s, ")");
  let text = "";
  const push = (tok: InlineToken) => { if (text) out.push({ t: "text", v: text }); text = ""; out.push(tok); };
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === "`") {
      const j = tick(i + 1);
      if (j > i + 1) { push({ t: "code", v: s.slice(i + 1, j) }); i = j + 1; continue; }
    } else if (c === "*" && s[i + 1] === "*") {
      const j = star2(i + 2);
      if (j > i + 2) { push({ t: "strong", v: s.slice(i + 2, j) }); i = j + 2; continue; }
      text += "**"; i += 2; continue;
    } else if (c === "*" && s[i + 1] !== undefined && !SPACE.test(s[i + 1]!)) {
      const j = star(i + 1);
      if (j > i + 1) { push({ t: "em", v: s.slice(i + 1, j) }); i = j + 1; continue; }
    } else if (c === "[") {
      const j = bracket(i + 1);
      const end = j > i + 1 && s[j + 1] === "(" && paren(j + 2) !== -1 ? urlEnd(s, j + 2, jump) : -1;
      if (end > 0) { push({ t: "link", v: s.slice(i + 1, j), href: s.slice(j + 2, end) }); i = end + 1; continue; }
    }
    text += c;
    i++;
  }
  text += input.slice(s.length);
  if (text) out.push({ t: "text", v: text });
  return out;
}
