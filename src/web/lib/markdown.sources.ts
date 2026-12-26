// Finds a run of source links at the end of a paragraph or list item ("… ([tirto.id](a), [kompas.com](b))."), which the chat
// shows as one chip. Pure; the text itself is never changed, so copying a message still gives the original markdown.
import { safeUrl } from "./chat.links.ts";
import { INLINE_MAX, inlineTokens } from "./markdown.inline.ts";

export interface Source { label: string; href: string }

/** What is known about a source's page; without one a row shows the site and the address. */
export interface LinkCard { url: string; site: string; title?: string; description?: string; icon?: string; from: "address" | "search" | "page" }

export interface SourceRun {
  /** The sentence before the links, without the brackets and spaces that wrapped them. */
  head: string;
  sources: Source[];
  /** What closes the sentence after the links (a full stop, or a bracket the run did not open). */
  tail: string;
}

/** A source's site name: the address's host without "www.". `href` must be a valid address. */
export const hostOf = (href: string): string => new URL(href).hostname.replace(/^www\./, "");

const BETWEEN = /^[\s,()[\]]*$/;
const AFTER = /^[\s,)\]]*[.!?…]?[\s)\]]*$/;
const NUMBER_OR_WORD = /^(\d{1,3}|(source|sumber)(\s*\d{1,3})?)$/i;
const DOMAIN = /^[^\s./]+(\.[^\s./]+)+$/;

/** True for a label that only names where the link goes: its own domain or address, a number, "source" or "sumber". */
function isSourceLabel(label: string, href: string): boolean {
  const l = label.trim().toLowerCase();
  if (NUMBER_OR_WORD.test(l)) return true;
  const named = l.replace(/^https?:\/\//, "").split(/[/?#]/)[0]!.replace(/^www\./, "");
  const host = hostOf(href);
  return DOMAIN.test(named) && (host === named || host.endsWith(`.${named}`));
}

/** The head without the last `count` opening brackets and the spaces and commas around them, and how many were not found. */
function unwrap(head: string, count: number): { head: string; missing: number } {
  let end = head.length;
  let missing = count;
  while (end > 0) {
    const c = head[end - 1]!;
    if ((c === "(" || c === "[") && missing > 0) missing--;
    else if (!/[\s,]/.test(c)) break;
    end--;
  }
  return { head: head.slice(0, end), missing };
}

/** The run of 2 or more source links that ends `text`, or null. */
export function splitSources(text: string): SourceRun | null {
  if (text.length > INLINE_MAX) return null;
  // A run is two links or more: without them the text is not parsed here, only once when it is drawn.
  if (text.indexOf("](") === text.lastIndexOf("](")) return null;
  const tokens = inlineTokens(text);
  const last = tokens.at(-1);
  const after = last?.t === "text" ? last.v : "";
  if (!AFTER.test(after)) return null;
  const sources: Source[] = [];
  let inside = ""; // the separators between the run's links
  let pending = "";
  let start = text.length - after.length;
  let at = start;
  for (let k = tokens.length - (after ? 2 : 1); k >= 0; k--) {
    const t = tokens[k]!;
    if (t.t === "text" && BETWEEN.test(t.v)) { pending = t.v + pending; at -= t.v.length; continue; }
    if (t.t !== "link") break;
    const href = safeUrl(t.href);
    if (!href || !isSourceLabel(t.v, href)) break;
    sources.unshift({ label: t.v, href });
    inside = pending + inside;
    pending = "";
    at -= t.v.length + t.href.length + "[]()".length;
    start = at;
  }
  if (sources.length < 2) return null;
  // Closing brackets with no opener inside the run close one in the head; one with no opener anywhere stays in the sentence.
  let open = 0;
  let closers = 0;
  for (const c of inside + after) {
    if (c === "(" || c === "[") open++;
    else if (c === ")" || c === "]") { if (open > 0) open--; else closers++; }
  }
  const { head, missing } = unwrap(text.slice(0, start), closers);
  const stop = after.replace(/[\s,)\]]/g, "");
  return { head, sources, tail: ")".repeat(missing) + stop };
}
