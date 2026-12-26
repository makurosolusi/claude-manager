// Turns the machine tokens our own system forces into a manager's reply into plain words, for what the owner sees (web chat,
// Telegram). Display only: the stored text keeps the literal marker the verify gate reads. Nothing else is touched.

export type PlainLang = "id" | "en";

const NOTE: Record<PlainLang, string> = { id: "(belum dicek ulang)", en: "(not double-checked yet)" };
const ID_HINT = /\b(yang|dan|sudah|belum|tidak|untuk|dengan|ini|itu|saya|kamu|bisa)\b/i;
/** A report id as the gate writes it (UNVERIFIED_RE). */
const RID = "r-[0-9a-z]{4,40}";
/** An unverified marker with one or more ids ("[unverified r-a, r-b]"). */
const ONE_MARKER = `\\[unverified ${RID}(?:\\s*(?:,|and|&)\\s*${RID})*\\]`;
/**
 * A run of markers (only spaces, commas, "and" or "dan" between them), any case, with the sentence end and space before it:
 * the gate reads each id with UNVERIFIED_RE; the owner sees one note at the end of the sentence.
 */
const MARKER_RE = new RegExp(`([.!?]?)[ \\t]*${ONE_MARKER}(?:(?:[ \\t]|,|&|\\band\\b|\\bdan\\b)*${ONE_MARKER})*`, "gi");
/** Labels that name no thing; any other label says what is unchecked and stays. */
const EMPTY_LABEL = "(?:detail teknis|technical details|details?)";
/** A line left with only such a label and the note ("Detail teknis: (note)."), as its bullet and its line end. */
const labelLineRe = (note: string): RegExp =>
  new RegExp(`^([ \\t]*(?:[-*+] )?)(?:\\*\\*)?${EMPTY_LABEL}(?:\\*\\*)?:(?:\\*\\*)?[ \\t]*${note.replace(/[()]/g, "\\$&")}[.!?]?[ \\t]*(\\n|$)`, "gim");

/** An empty label goes; the line goes too when the note is said elsewhere. The fact is never lost. */
function withoutEmptyLabels(text: string, note: string): string {
  const line = labelLineRe(note);
  let said = text.replace(line, "").includes(note);
  return text.replace(line, (_, bullet: string, end: string) => {
    if (said) return "";
    said = true;
    return `${bullet}${note}${end}`;
  });
}
/** A whole line that is only a verify label ("[verify r-…]" with its details). */
const VERIFY_LINE_RE = /^[ \t]*\[verify r-[0-9a-z]{4,40}\b[^\]\n]*\][ \t]*(?:\n|$)/gim;
/** A code span holding only a report id, with the space before it: dropped whole, never left as an empty "``". */
const CODE_ID_RE = /[ \t]*`[ \t]*r-[0-9a-f]{6,40}[ \t]*`/gi;
/** A bare report id: "r-" plus 6 or more hex digits, with the space before it (and a wrapping bracket pair). */
const BARE_ID_RE = /[ \t]*\(?\br-[0-9a-f]{6,40}\b\)?/gi;

/** The language of `text`: Indonesian when it holds a common Indonesian word, else English. */
export const plainLang = (text: string): PlainLang => (ID_HINT.test(text) ? "id" : "en");

/**
 * `[unverified r-…]` becomes a short note in the message's language at the end of its sentence ("Done (not double-checked yet).");
 * lone `[verify r-…]` lines and bare `r-…` ids are dropped.
 */
export function plainMarkers(text: string, lang: PlainLang = plainLang(text)): string {
  if (!/r-/i.test(text)) return text;
  const note = (_: string, end: string, at: number) => `${at > 0 && !/\s/.test(text[at - 1] ?? "") ? " " : ""}${NOTE[lang]}${end}`;
  const plain = text.replace(MARKER_RE, note).replace(VERIFY_LINE_RE, "").replace(CODE_ID_RE, "").replace(BARE_ID_RE, "");
  return withoutEmptyLabels(plain, NOTE[lang]);
}
