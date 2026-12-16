import { emphasize } from "./telegram.emphasis.ts";
import { splitHtml, stripHtml, visibleLength } from "./telegram.html.split.ts";
import { layoutTable } from "./telegram.table.ts";
import { escapeHtml, MD_MARK, TG_CAPTION_MAX, TG_TEXT_MAX } from "./telegram.text.ts";

// Markdown to Telegram HTML (the tags core.telegram.org/bots/api lists for parse_mode HTML: b i s code pre a blockquote).
// Pure and line based: code spans and fences are lifted out first, the rest is escaped (& < > only) before inline rules run.

/** A quote longer than this is sent collapsed (expandable blockquote). */
export const QUOTE_EXPAND_CHARS = 600;
const SAFE_URL_RE = /^(?:https?:\/\/|mailto:|tg:\/\/)[^\s<>]+$/i;
const FENCE_RE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const RULE_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const MARK_OPEN = "";
const MARK_CLOSE = "";
const MARK_RE = new RegExp(`${MARK_OPEN}(\\d+)${MARK_CLOSE}`, "g");

const attr = (s: string): string => escapeHtml(s).replace(/"/g, "&quot;");

/** Inline rules on one line of raw text. */
function inline(raw: string, stash: string[]): string {
  const keep = (html: string): string => `${MARK_OPEN}${stash.push(html) - 1}${MARK_CLOSE}`;
  // Bounded repeats keep every pattern linear on a long line with unmatched openers.
  let s = raw.replace(/\\([\\`*_~[\]\-+#>|])/g, (_m, ch: string) => keep(escapeHtml(ch))); // backslash escapes: literal
  s = s.replace(/(`+)(?!`)([\s\S]{0,1000}?[^`])\1(?!`)/g, (_m, _t, code: string) => keep(`<code>${escapeHtml(code.trim())}</code>`));
  s = s.replace(/\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g, (_m, label: string, url: string) =>
    SAFE_URL_RE.test(url) && !url.includes(MARK_OPEN) ? keep(`<a href="${attr(url)}">${inline(label, stash)}</a>`) : `${label} (${url})`);
  return emphasize(escapeHtml(s));
}

/** Puts the lifted code and links back; nested lifts (a code span in a link label) resolve in further passes. */
function restore(s: string, stash: string[]): string {
  let out = s;
  while (out.includes(MARK_OPEN)) out = out.replace(MARK_RE, (_m, i: string) => stash[Number(i)]!);
  return out;
}

const codeBlock = (lang: string, lines: string[]): string => {
  const body = escapeHtml(lines.join("\n"));
  return lang ? `<pre><code class="language-${lang}">${body}</code></pre>` : `<pre>${body}</pre>`;
};

/** Converts Markdown text to Telegram HTML; text with no markdown comes back escaped and unchanged. */
export function mdToHtml(markdown: string): string {
  const src = markdown.replace(/[]/g, "").replace(/\r\n?/g, "\n").trim().split("\n");
  const stash: string[] = [];
  const out: string[] = [];
  const indents: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const text = src[i]!;
    const fence = FENCE_RE.exec(text);
    if (fence) {
      const body: string[] = [];
      for (i++; i < src.length && !src[i]!.trimStart().startsWith(fence[1]!); i++) body.push(src[i]!);
      out.push(codeBlock(fence[2]!, body));
      continue;
    }
    if (text.trimStart().startsWith("|") && i + 1 < src.length && TABLE_SEP_RE.test(src[i + 1]!)) {
      const rows: string[] = [];
      for (; i < src.length && src[i]!.trimStart().startsWith("|"); i++) rows.push(src[i]!.trim());
      i--;
      const table = layoutTable(rows);
      if (table.kind === "pre") out.push(codeBlock("", table.lines));
      else out.push(table.lines.map((card) => card.split("\n").map((l) => inline(l, stash)).join("\n")).join("\n\n"));
      if (table.continued) out.push(escapeHtml(table.continued));
      continue;
    }
    if (/^\s*>/.test(text)) {
      const quote: string[] = [];
      for (; i < src.length && /^\s*>/.test(src[i]!); i++) quote.push(src[i]!.replace(/^\s*>\s?/, ""));
      i--;
      const html = quote.map((q) => inline(q, stash)).join("\n");
      out.push(`<blockquote${visibleLength(html) > QUOTE_EXPAND_CHARS ? " expandable" : ""}>${html}</blockquote>`);
      continue;
    }
    const head = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(text);
    if (head) {
      out.push(`<b>${inline(head[1]!, stash).replace(/<\/?b>/g, "")}</b>`);
      continue;
    }
    if (RULE_RE.test(text)) { out.push("──────"); continue; }
    const bullet = BULLET_RE.exec(text);
    if (bullet) {
      const indent = bullet[1]!.replace(/\t/g, "    ").length;
      while (indents.length && indents[indents.length - 1]! > indent) indents.pop();
      if (indents[indents.length - 1] !== indent) indents.push(indent);
      const level = indents.length - 1;
      out.push(`${"  ".repeat(level)}${level % 2 ? "◦" : "•"} ${inline(bullet[2]!, stash)}`);
      continue;
    }
    if (text.trim()) indents.length = 0;
    out.push(inline(text, stash));
  }
  return restore(out.join("\n"), stash);
}

/** One message part: Telegram HTML, and the same text as clean plain text for the parse-error resend. */
export interface FormattedPart { html: string; plain: string }

const asPart = (html: string): FormattedPart => ({ html, plain: stripHtml(html) });

/**
 * Text as parts of at most `max` visible characters, split after conversion, never inside a tag or fence. Only text
 * marked with `asMarkdown` is converted; anything else (what peers and workers wrote) is escaped and shown as written.
 */
export function formatParts(text: string, max = TG_TEXT_MAX): FormattedPart[] {
  const html = text.startsWith(MD_MARK) ? mdToHtml(text.slice(MD_MARK.length)) : escapeHtml(text.trim());
  return splitHtml(html, max).map(asPart);
}

/** A part cut to `max` visible characters (the last one before `suffix`), balanced, with `suffix` (plain text) after it. */
export function clipPart(part: FormattedPart, max: number, suffix: string): FormattedPart {
  const [first = ""] = splitHtml(part.html, max - suffix.length);
  return asPart(first + escapeHtml(suffix));
}

/** A photo caption: the same conversion, cut to 1024 visible characters and ending in "…" when cut. */
export function formatCaption(markdown: string): FormattedPart | null {
  const html = mdToHtml(markdown);
  if (!visibleLength(html)) return null;
  return visibleLength(html) <= TG_CAPTION_MAX ? asPart(html) : clipPart(asPart(html), TG_CAPTION_MAX, "…");
}
