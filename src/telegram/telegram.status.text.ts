import { MD_MARK } from "./telegram.text.ts";

// What counts as status, judged by shape: a closing card ("Done: name [verified]" then Done/Debt/Next sections), a
// Done/Debt/Next summary, a host status block or a lone verify chip. Labels may carry bullets ("- Done:", "• Next:") and
// bold marks, in English or Indonesian. A real answer that merely starts with "Status:" or has one "Done:" line is not
// status; a real answer followed by such a block keeps the answer and loses the recap (`withoutRecap`).

const LABELS = "done|debt|next|open|still open|selesai|utang|berikutnya|working|waiting on you";
/** A section line: a label and a colon, items may follow on the same line. */
const SECTION_RE = new RegExp(`^(?:${LABELS})\\s*:`, "i");
/** A closing-card header ("Done: name [verified]", "Turn ended: name, 2 still open [unverified (1)]"). */
const CARD_HEAD_RE = /^(?:done|selesai|turn ended):\s.*\[(?:verified|unverified[^\]]*)\]$/i;
/** A verify chip on its own line. */
const CHIP_RE = /^\[(?:verified|unverified[^\]]*)(?:\s+r-[0-9a-f]+)?\]$/i;
/** The head of a host status block; it is status only with sections under it. */
const STATUS_HEAD_RE = /^(?:progress summary|status|ringkasan)\s*:/i;
const BULLET_RE = /^[-•*–]\s+/;

const clean = (line: string): string => line.replace(/\*\*/g, "").replace(BULLET_RE, "").trim();
const linesOf = (text: string): string[] => text.replace(MD_MARK, "").split("\n");

/** The non-blank lines form one status block from the first line to the last. */
function statusBlock(raw: readonly string[]): boolean {
  const lines = raw.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const head = clean(lines[0]!);
  const cardHead = CARD_HEAD_RE.test(head);
  const statusHead = STATUS_HEAD_RE.test(head);
  if (!cardHead && !statusHead && !SECTION_RE.test(head) && !CHIP_RE.test(head)) return false;
  let sections = SECTION_RE.test(head) && !cardHead ? 1 : 0;
  for (const l of lines.slice(1)) {
    const c = clean(l);
    if (SECTION_RE.test(c)) sections++;
    else if (CHIP_RE.test(c)) continue;
    else if (!(BULLET_RE.test(l) && sections > 0)) return false; // an item belongs under a section
  }
  if (cardHead) return true;
  if (CHIP_RE.test(head)) return lines.length === 1 || sections > 0;
  return statusHead ? sections >= 1 : sections >= 2;
}

/** The whole text is status (a card, a Done/Debt/Next summary, a status block or a chip): never sent unasked. */
export function isStatusText(text: string): boolean {
  return statusBlock(linesOf(text));
}

/** The answer without a trailing status recap; "" when the whole text is status. */
export function withoutRecap(text: string): string {
  const lines = linesOf(text);
  if (statusBlock(lines)) return "";
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() && statusBlock(lines.slice(i))) return lines.slice(0, i).join("\n").trim();
  }
  return text.replace(MD_MARK, "").trim();
}

/** The text a repeat is judged on: case, spacing and changing counts do not make a card new. */
export const repeatForm = (text: string): string => text.replace(MD_MARK, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
