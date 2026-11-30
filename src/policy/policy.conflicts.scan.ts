import { capsIn } from "./policy.handback.ts";
import type { Capability } from "./policy.types.ts";

// Rule-line scanner for CLAUDE.md vs matrix. Built to miss rather than misreport: a false hit tells a manager that a
// quality or privacy rule disagrees with its permissions. So a hit needs the rule word to govern the action verb
// itself, and whatever follows the verb to be about who may order it, never a condition on quality or content.

type Kind = "restricts" | "grants" | "browser";
export interface Hit { line: number; quote: string; kind: Kind; caps: Capability[] }

/** Longer lines and sentences are skipped: not a one-line rule, and it bounds the regexes' backtracking. */
const LINE_MAX = 2000;
const SENTENCE_MAX = 300;
const QUOTE_MAX = 80;
/** A line that leaves the decision to the matrix agrees with it by definition. */
const DEFERS_RE = /\b(claude-manager|matrix|matriks)\b/i;
const BROWSER_RE = /\b(browser|playwright)\b/i;
const BROWSER_RESTRICT_RE = /\b(don['’]?t|do not|never|jangan|dilarang|larangan|forbidden|not allowed|unless|only (when|if|on)|kecuali|hanya (bila|atas|jika|kalau))\b/i;
/** Conditions on quality or content: never a permission rule, whatever else the sentence says. */
const QUALITY_RE = /\b(tests?|lint|typecheck|ci|reviews?|reviewed|reviewer|secrets?|credentials?|kredensial|pii|stubs?|placeholder|force|todo|changelog|checklist|builds?|debug|logs?|\.env)\b/i;

const VERB = "(?:git\\s+)?(?:push|publish|deploy|release|tag|commit|merge|rebase)(?![\\w-])";
const VERBS = `(${VERB}(?:(?:\\s*[/,]\\s*(?:(?:or|and|atau|dan)\\s+)?|\\s+(?:or|and|atau|dan)\\s+)${VERB})*)`;
/** What may come before the rule: nothing, a label naming the actions ("Deploy/push:") or who it is for. */
const LEAD = `^(?:(?:git|rules?|${VERB})[\\s/&,]*)*:?\\s*(?:(?:please|you|must|should|agents?|workers?|claude|kamu|tolong)\\s+)*`;
const RESTRICT = "(?:don['’]?t|do not|never|jangan|dilarang|forbidden to|not allowed to)\\s+(?:(?:ever|pernah|langsung|auto|automatically|run|melakukan)\\s+)*";
const TARGET = "(?:\\s+(?:(?:to|ke|into)\\s+(?:the\\s+)?(?:main|master|origin|remote|branch utama)|anything|(?:the\\s+|your\\s+|any\\s+)?(?:code|changes|work|branch)))";
const WHO = "(?:i|the\\s+(?:owner|user)|owner|user)\\s+(?:explicitly\\s+)?(?:asks?|tells?|says?|orders?|requests?|confirms?|instructs?|approves?)";
const ORDERED = `(?:(?:explicitly\\s+)?(?:asked|told|ordered|instructed|requested|approved)|${WHO})\\b`;
const ORDERED_ID = "(?:eksplisit\\s+)?(?:diperintah|diminta|disuruh|diizinkan|perintah|izin|persetujuan|konfirmasi)\\w*";
const WITHOUT = "without\\s+(?:(?:my|explicit|prior|an?|any|the\\s+(?:owner|user)['’]s)\\s+)*(?:approval|permission|consent|confirmation|order|asking|being (?:asked|told))\\b";
const PERMISSION = `\\s*,?\\s+(?:(?:unless|until)\\s+${ORDERED}|${WITHOUT}|kecuali\\s+${ORDERED_ID}|tanpa\\s+${ORDERED_ID}|sendiri\\b|yourself\\b|on your own\\b)`;
const ONLY = `\\s+(?:only\\s+(?:when|if)\\s+${ORDERED}|hanya\\s+(?:bila|jika|kalau|atas)\\s+${ORDERED_ID}|needs?\\s+(?:(?:my|an?|explicit|the\\s+owner['’]s)\\s+)*(?:approval|permission|order)\\b|butuh\\s+${ORDERED_ID})`;

const FORBIDS_RE = new RegExp(`${LEAD}${RESTRICT}${VERBS}${TARGET}*(?:(${PERMISSION})|\\s*$)`, "i");
const ONLY_RE = new RegExp(`${LEAD}${VERBS}${TARGET}*${ONLY}`, "i");
/** "wait for approval": makes a bare "don't merge to main" beside it a permission rule. */
const WAIT_RE = /^(?:wait for (?:my |the owner['’]s )?(?:approval|confirmation|the owner)|tunggu (?:konfirmasi|persetujuan|izin))\b\W*/i;
const BARE_TARGET_RE = new RegExp(`${TARGET}\\s*$`, "i");
const GRANT_VERB_RE = /^(?:you may|you are (?:free|allowed) to|feel free to|(?:kamu |anda )?(?:bebas|boleh langsung))\s+(?:git\s+)?([a-z/]+)/i;
const GRANT_FREE_RE = /^(?:git\s+)?([a-z/]+)\b[^,]*\b(?:without asking|no need to ask|tanpa (?:perlu )?izin)\b/i;

export const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const clean = (line: string) => line.replace(/[*_`>#]+/g, "").replace(/^\s*([-+]|\d+\.)\s+/, "").replace(/\s+/g, " ").trim();
/** Sentences of a cleaned line, asides in parentheses dropped. */
const sentences = (line: string) => line.replace(/\s*\([^)]*\)/g, "").split(/[.!?;…]+(?:\s+|$)|\s+[—–→]\s+/).map((s) => s.trim()).filter((s) => s && s.length <= SENTENCE_MAX);

/** The push/git caps one line withholds permission for; [] when it is not a permission rule. */
function restricted(line: string): Capability[] {
  const parts = sentences(line);
  const waits = parts.some((p) => WAIT_RE.test(p));
  const caps = parts.flatMap((part) => {
    const s = part.replace(WAIT_RE, "");
    if (QUALITY_RE.test(s)) return [];
    const only = ONLY_RE.exec(s);
    if (only) return capsIn(only[1]!);
    const m = FORBIDS_RE.exec(s);
    if (!m) return [];
    // No "unless asked" in the sentence: the rest of the line must not make it a quality or branch-workflow rule.
    if (!m[2] && (QUALITY_RE.test(line) || (!waits && BARE_TARGET_RE.test(s)))) return [];
    return capsIn(m[1]!);
  });
  return [...new Set(caps)];
}

const granted = (line: string): Capability[] =>
  sentences(line).flatMap((s) => capsIn((GRANT_VERB_RE.exec(s) ?? GRANT_FREE_RE.exec(s))?.[1] ?? ""));

/** Rule hits of one file's text; headings and fenced code blocks are skipped. */
export function scanText(text: string): Hit[] {
  const hits: Hit[] = [];
  let fenced = false;
  text.split("\n").forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced || raw.length > LINE_MAX || !raw.trim() || /^\s*#/.test(raw) || DEFERS_RE.test(raw)) return;
    const line = clean(raw);
    const add = (kind: Kind, caps: Capability[]) => caps.length && hits.push({ line: i + 1, quote: clip(line, QUOTE_MAX), kind, caps });
    if (BROWSER_RE.test(raw) && BROWSER_RESTRICT_RE.test(raw)) add("browser", ["web"]);
    const held = restricted(line);
    if (held.length) add("restricts", held);
    else add("grants", [...new Set(granted(line))]);
  });
  return hits;
}
