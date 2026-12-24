import { plainLang, type PlainLang } from "../voice/voice.plain.ts";
import { cleanForSpeech } from "../voice/voice.speech.ts";

// What a voice note on Telegram says for a written answer (docs/plans/telegram-voice.md). Pure; no model call.

/** A readable answer longer than this carries the Listen button. */
export const LISTEN_MIN_CHARS = 400;
export const LISTEN_LABEL: Readonly<Record<PlainLang, string>> = { id: "Dengarkan", en: "Listen" };
const FULL_MAX = 4000;
const SHORT_MAX = 500;
const REST: Readonly<Record<PlainLang, string>> = { id: "Selengkapnya ada di teksnya.", en: "The rest is in the text." };

const HEADING_RE = /^\s{0,3}#{1,6}(\s|$)/;
const RULE_RE = /^\s*([-*_=]\s*){3,}$/;
const TABLE_DIVIDER_RE = /^\s*\|?(\s*:?-{2,}:?\s*\|)+(\s*:?-{2,}:?)?\s*$/;
const LIST_MARK_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;

/** The lines without headings, rules, tables and list marks; a list item ends like a sentence, so it can be cut there. */
function prose(text: string): string {
  const lines = text.split("\n");
  const table = new Set<number>();
  lines.forEach((line, i) => {
    if (/^\s*\|/.test(line)) table.add(i);
    if (!TABLE_DIVIDER_RE.test(line)) return;
    // a table without outer pipes: its header above and every row below
    table.add(i).add(i - 1);
    for (let j = i + 1; lines[j]?.includes("|"); j++) table.add(j);
  });
  return lines
    .filter((line, i) => !table.has(i) && !HEADING_RE.test(line) && !RULE_RE.test(line))
    .map((line) => {
      if (!LIST_MARK_RE.test(line)) return line;
      const item = line.replace(LIST_MARK_RE, "").trimEnd();
      return /[.!?:;,]$/.test(item) ? item : `${item}.`;
    })
    .join("\n");
}

/** `full` for the Listen button, `short` for the note that answers a spoken message; `cut` when `short` leaves something out. */
export function spokenForm(text: string): { lang: PlainLang; short: string; cut: boolean; full: string } {
  const plain = cleanForSpeech(prose(text), Infinity);
  if (!/[\p{L}\p{N}]/u.test(plain)) return { lang: plainLang(text), short: "", cut: false, full: "" };
  const lang = plainLang(plain);
  const cut = plain.length > SHORT_MAX;
  const full = cleanForSpeech(plain, FULL_MAX);
  if (!cut) return { lang, short: plain, cut, full };
  const head = cleanForSpeech(plain, SHORT_MAX - REST[lang].length - 2); // room for a space and an added full stop
  return { lang, short: `${head}${/[.!?]$/.test(head) ? "" : "."} ${REST[lang]}`, cut, full };
}
