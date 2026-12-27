import { normalizeText } from "../brain/brain.score.ts";
import type { OwnerQuestion } from "../needs/needs.types.ts";

// Questions to the owner as text (docs/plans/improve-backbone.md §2): the ones a manager left in its reply, whether two are the same,
// and what a plain "ya" or "tidak" answers. Pure, no node imports: the Stop hook, the host and the page may all use it.

/** One question found in a reply. */
export interface Ask { text: string; recommend?: string }

export const ASKS_MAX = 5;
export const QUESTION_MAX = 300;
export const RECOMMEND_MAX = 80;
/** Only the end of a longer reply is read, and only this much of one list item. */
const REPLY_MAX = 20_000;
const ITEM_MAX = 2000;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Markdown marks off, the words stay. */
export const plainText = (md: string): string => md
  .replace(/!?\[([^[\]]*)\]\([^()\s]*\)/g, "$1")
  .replace(/`|\*\*|__|~~/g, "")
  .replace(/^[ \t]*(?:(?:#{1,6}|>|[-*•]|\d+[.)])[ \t]+)+/gm, "")
  .replace(/(?<![\p{L}\p{N}*])\*([^\s*][^*\n]*)\*(?![\p{L}\p{N}*])/gu, "$1");

const FENCE = /^[ \t]*(```|~~~)[^\n]*(?:\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|$(?![\s\S]))|$)/gm;
const QUOTED_LINE = /^[ \t]*>[^\n]*$/gm;
const QUOTED = /`[^`\n]*`|"[^"\n]*"|“[^“”\n]*”|‘[^‘’\n]*’|«[^«»\n]*»|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])/gu;
/** Stands for a quoted character, so a quote never matches and every position stays the same. */
const HIDDEN = "";

const WHO = "(?:bapak|ibu|pak|bu|anda|kamu|mas|mbak|kakak|kak)";
const DECISION = "(?:keputusan|jawaban|persetujuan|konfirmasi|pilihan|balasan)";
/** A heading that says the list below waits on him; the rest of the line may only be a count, a colon and the first item. */
const HEADING = new RegExp(`^(?:(?:saya|masih|sedang|lagi|yang)\\s+)*(?:(?:menunggu|tunggu)\\s+(?:${DECISION}\\s+(?:dari\\s+)?)?${WHO}|(?:butuh|perlu)\\s+${DECISION}\\s+(?:dari\\s+)?${WHO}` +
  "|(?:still\\s+)?waiting\\s+(?:on|for)\\s+(?:you|your\\s+(?:decision|answer|approval|reply|ok))|(?:still\\s+)?needs?\\s+your\\s+(?:decision|answer|approval|reply|ok))\\s*(?:\\(\\d+\\))?\\s*(?::\\s*(.*))?$", "i");
const ANY_HEADING = /^\s*(?:#{1,6}\s|\*\*[^*\n]+\*\*:?\s*$)/;
const LIST_ITEM = /^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/;
const NOTHING = /^(?:(?:tidak|tak|nggak|gak|belum) ada|nihil|kosong|none|nothing|no (?:open|decisions?|questions?)|n\/a|[-–—]+$)/i;
const DONE_ITEM = /^\s*(?:(?:[-*•]|\d+[.)])\s+)?(?:\[[xX]\]|✅|~~)/;

/** Where a question to him starts, in the two languages. */
const ASKING = /(?<!\p{L})(?:boleh(?:kah)?\s+saya|apakah\s+saya|mau(?:kah)?\s+saya|may\s+i|shall\s+i|do\s+you\s+want\s+me)(?!\p{L})/iu;
/** A question about the reason, one that reports what somebody asked, or a table cell. */
const NOT_ASKING = /^\||^\P{L}*(?:kenapa|mengapa|bagaimana|gimana|kapan|why|how|when|what)(?!\p{L})|(?<!\p{L})(?:bertanya|ditanya|menanyakan|tanya|asked|asks|asking|wondered)(?!\p{L})/iu;
/** The next sentence answers it: the question was rhetorical. */
const SELF_ANSWER = /^(?:(?:ya|iya|tidak|belum|sudah|tentu|jelas|yes|no|nope|of course)\s*(?:[,.!;:–—-]|karena(?!\p{L})|because(?!\p{L})|$)|(?:karena|because|the answer)(?!\p{L}))/iu;
const SENTENCE = /[^\n]*?(?:[.!?…]+[)\]"'”’*_`]*(?=\s|$)|$)|\n/gm;
/** A closing block that may follow the question. */
const FOOTER = /^\W*(?:detail teknis|catatan teknis|technical details?|saran saya|rekomendasi saya|my (?:advice|recommendation))(?!\p{L})/iu;
const ADVICE_LEAD = "(?:(?:saran|rekomendasi)\\s+saya|my\\s+(?:advice|recommendation))\\s*:\\s*";
const ADVICE = new RegExp(`\\s*\\(${ADVICE_LEAD}([^()\\n]+)\\)|${ADVICE_LEAD}([^\\n]+)`, "i");

/** The first sentence after "saran saya:" or "my advice:", without its full stop. */
function adviceIn(raw: string): string | undefined {
  const m = ADVICE.exec(plainText(raw.slice(0, ITEM_MAX)));
  const said = (m?.[1] ?? m?.[2] ?? "").trim();
  const first = (/^.*?[.!?](?=\s|$)/.exec(said)?.[0] ?? said).replace(/[.\s]+$/, "");
  return first ? cut(first, RECOMMEND_MAX) : undefined;
}

const askOf = (text: string, recommend?: string): Ask => ({ text: cut(text, QUESTION_MAX), ...(recommend ? { recommend } : {}) });

const TO_HIM = new RegExp(`(?<!\\p{L})(?:${WHO}|you|yours?|yourself)(?!\\p{L})`, "iu");
/** A word of waiting or asking anywhere keeps the entry. */
const WANTING = /(?<!\p{L})(?:(?:me)?nunggu|tunggu|(?:mem)?butuh(?:kan)?|(?:me(?:mer)?)?perlu(?:kan)?|(?:me)?minta|mohon|sarankan|usulkan|tahan|tunda|need(?:s|ed)?|wait(?:s|ed|ing)?|ask(?:s|ed|ing)?)(?!\p{L})/iu;
/** The manager saying what it did or left: "Saya masukkan …", "tidak saya sentuh", "I have not …". */
const OWN_DEED = new RegExp("(?:^|[.!;]\\s+)(?:saya\\s+(?:(?:sudah|telah|juga|hanya|tidak)\\s+)*(?!(?:sudah|telah|juga|hanya|tidak|bisa|dapat|belum|akan|mau|ingin|harus|sedang|masih|punya|tahu|yakin)(?!\\p{L}))\\p{L}+" +
  "|i\\s+(?:have\\s+(?:not\\s+)?(?:\\p{L}+(?:ed|en)|left|put|sent)|haven't|did\\s+not|didn't|left|put|\\p{L}+ed)(?!\\p{L}))|(?<!\\p{L})(?:sudah|tidak)\\s+saya(?!\\p{L})", "iu");

/** An entry that only tells what happened: nothing asked, advised or wanted, and no word to him. */
const isReport = (entry: string, first: string): boolean => OWN_DEED.test(first) && !entry.includes("?") && !TO_HIM.test(entry) && !WANTING.test(entry) && !ADVICE.test(entry);

/** The same rule for a stored question, whose text is all that is left of its entry; a kept advice means it advised. */
export const isStoredReport = (q: Pick<OwnerQuestion, "text" | "recommend">): boolean => !q.recommend && isReport(q.text, q.text);

/** One entry under a heading: its first line without the advice. */
function itemOf(raw: string): Ask | null {
  if (DONE_ITEM.test(raw)) return null;
  const plain = plainText(raw.slice(0, ITEM_MAX));
  const text = plain.split("\n")[0]!.replace(ADVICE, "").replace(/\s+/g, " ").trim();
  if (!text || (NOTHING.test(text) && !text.includes("?")) || isReport(plain, text)) return null;
  return askOf(text, adviceIn(raw));
}

/** What stands under a "Menunggu Bapak" or "Waiting on you" heading: the list, or the one paragraph. */
function underHeadings(text: string): Ask[] {
  const lines = text.split("\n");
  const out: (Ask | null)[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = HEADING.exec(lines[i]!.replace(/^[\s#*•-]+|[*_]/g, "").replace(/\p{Extended_Pictographic}️?/gu, "").trim());
    if (!h) continue;
    if (h[1]) {
      out.push(itemOf(h[1]));
      continue;
    }
    const items: string[] = [];
    let base = 0;
    let list = false;
    let gap = false;
    for (; i + 1 < lines.length; i++) {
      const line = lines[i + 1]!;
      if (!line.trim()) {
        gap = true;
        continue;
      }
      if (ANY_HEADING.test(line)) break;
      const li = LIST_ITEM.exec(line);
      if (li && (!items.length || (list && li[1]!.length <= base))) {
        if (!items.length) [base, list] = [li[1]!.length, true];
        items.push(line);
      } else if (!items.length) items.push(line);
      else if (gap && !li) break; // the list or paragraph is over
      else items[items.length - 1] += `\n${line}`;
      gap = false;
    }
    out.push(...items.map((x) => itemOf(list ? x : x.replace(/\n/g, " "))));
  }
  return out.filter((a) => a !== null);
}

/** The questions to him in the last paragraph (a closing advice or technical line aside). `seen` = `text` with quotes hidden. */
function inLastParagraph(text: string, seen: string): Ask[] {
  let end = seen.trimEnd().length;
  let start = 0;
  for (let skips = 0; end > 0; skips++) {
    const gap = [...seen.slice(0, end).matchAll(/\n[ \t]*\n/g)].at(-1);
    start = gap ? gap.index + gap[0].length : 0;
    if (skips >= 2 || !gap || !FOOTER.test(seen.slice(start, end))) break;
    end = seen.slice(0, gap.index).trimEnd().length;
  }
  const parts = [...seen.slice(start, end).matchAll(SENTENCE)].filter((m) => m[0].trim()).map((m) => ({ s: m[0].trim(), from: start + m.index, to: start + m.index + m[0].length }));
  const hits = parts.filter(({ s }, i) => /\?[)\]"'”’*_`]*$/.test(s) && ASKING.test(s) && !NOT_ASKING.test(s) && !SELF_ANSWER.test(parts[i + 1]?.s ?? "x"));
  return hits.map((h, i) => {
    const advice = adviceIn(text.slice(h.to, hits[i + 1]?.from)) ?? (hits.length === 1 ? adviceIn(text.slice(start, h.from)) : undefined);
    // Without a heading on its own line and the advice, so an entry `underHeadings` found already reads the same here.
    const said = plainText(text.slice(h.from, h.to)).replace(/\s+/g, " ").trim();
    return askOf((HEADING.exec(said)?.[1] ?? said).replace(ADVICE, ""), advice);
  });
}

/**
 * The questions a manager's reply leaves for the owner, at most ASKS_MAX: entries under a heading that says they wait on him, and a
 * question to him in the last paragraph. Code and quotes are skipped, and so are questions the reply answers itself.
 */
export function asksIn(reply: string): Ask[] {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  const text = reply.replace(/\r\n?/g, "\n").slice(-REPLY_MAX).replace(FENCE, blank).replace(QUOTED_LINE, blank);
  const seen = text.replace(QUOTED, (m) => HIDDEN.repeat(m.length));
  const out: Ask[] = [];
  for (const a of [...underHeadings(text), ...inLastParagraph(text, seen)]) if (!out.some((b) => sameQuestion(a.text, b.text))) out.push(a);
  return out.slice(0, ASKS_MAX);
}

/** Words every question to him has; they say nothing about what is asked. */
const STOCK = new Set(("boleh bolehkah saya apakah mau maukah bapak ibu pak bu anda kamu sekarang ini itu dan yang untuk dulu saja may i shall should can do you want me to the please now it this that and").split(" "));
const contentOf = (t: string) => normalizeText(t).split(" ").filter((w) => !STOCK.has(w)).join(" ");
/** A size as an aside, "(3 GB)": it says how much, not what. */
const SIZE = /\(\s*[\d.,]+\s*[kmgt]b\s*\)/gi;

/** The same question but for case, spaces and punctuation: only then may an answer given before count again. */
export const exactQuestion = (a: string, b: string): boolean => normalizeText(a) === normalizeText(b);

/**
 * Two wordings of one question: beside the polite words they have the same words in the same order. A word that only one has may
 * widen it ("… and the production database"), so that is another question: one asked twice does less harm than a wrong yes.
 */
export function sameQuestion(a: string, b: string): boolean {
  const own = contentOf(a.replace(SIZE, " "));
  return exactQuestion(a, b) || (own !== "" && own === contentOf(b.replace(SIZE, " ")));
}

/** Words that turn a question around or widen it. */
const TURNS = new Set("tidak jangan tanpa belum bukan kecuali dan juga serta termasuk sekaligus atau not without no except and also including or".split(" "));

/** Words a closing question adds or drops freely: they point at the thing, they are not the thing. */
const FILLER = new Set("di ke dari dengan nya satu pertanyaan one question kerjakan lanjutkan lanjut mulai buat jalankan proceed start continue go ahead".split(" "));
const ALL = new Set("semua seluruh semuanya all every everything".split(" "));
/** A name spoken to at the end, ", Malik?". */
const CALLED = /,\s*\p{Lu}\p{L}*\s*\?\s*$/u;
/** A turning word, "all", a number or a single letter: one the filed question lacks makes it another question. */
const narrows = (w: string): boolean => TURNS.has(w) || ALL.has(w) || /^(?:\p{N}+|\p{L})$/u.test(w);

/** What he is asked to allow: the word after the asking phrase, on normalized text. */
const ACTION = /(?<![\p{L}\p{N}])(?:boleh(?:kah)? saya|apakah saya|mau(?:kah)? saya|(?:may|shall|should|can) i|do you want me to) (\S+)/u;
const actionOf = (t: string): string | undefined => {
  const word = ACTION.exec(normalizeText(t))?.[1];
  return word && !FILLER.has(word) ? word : undefined;
};
const wordsOf = (t: string) => normalizeText(t.replace(SIZE, " ").replace(CALLED, "?")).split(" ").filter(Boolean);
const meant = (ws: string[]) => [...new Set(ws.filter((w) => !STOCK.has(w) && !FILLER.has(w)))];
/** A question that names nothing, "Boleh saya kerjakan?": it points at something said before it. */
export const isBare = (text: string): boolean => !meant(wordsOf(text)).length;

/**
 * Whether `said`, the question that closes a reply, is `filed` in other words. Looser than `sameQuestion`, so only for a question the
 * same turn filed: it decides what is shown twice, never what an answer counts for.
 */
export function rewords(said: string, filed: string): boolean {
  const spoken = wordsOf(said);
  const all = wordsOf(filed);
  if (!spoken.length || spoken.some((w) => narrows(w) && !all.includes(w))) return false;
  const [action, filedAction] = [actionOf(said), actionOf(filed)];
  if (action && filedAction && action !== filedAction) return false;
  const own = meant(spoken);
  const there = meant(all);
  if (own.length < 2) return !own.length || own[0] === there[0];
  return own.filter((w) => there.includes(w)).length / own.length >= 0.6;
}

const YES = new Set(["ya", "iya", "yes", "yep", "yup", "boleh", "setuju", "silakan", "silahkan"]);
const NO = new Set(["tidak", "tdk", "nggak", "ngga", "enggak", "gak", "ga", "jangan", "no", "nope"]);
/** May stand beside a yes or a no without changing it. "semua" and "all" count here because only one question is open. */
const BESIDE = new Set(["pak", "bu", "mas", "mbak", "kak", "saja", "dong", "deh", "please", "semua", "semuanya", "all"]);
const WORDS_MAX = 3;
const CHOICE = /(?<!\p{L})(?:apa|siapa|mana|kapan|berapa|bagaimana|gimana|kenapa|mengapa|pilih|what|which|who|when|where|how|why|choose|atau(?!\s+tidak)|or(?!\s+not))(?!\p{L})/iu;

type Answerable = Pick<OwnerQuestion, "text" | "recommend" | "options">;
const isYesNo = (text: string): boolean => text.split("?").length === 2 && !CHOICE.test(text);

/** Exactly a yes or a no, or null: a longer text says something the manager must read. */
function wordOf(said: string): "yes" | "no" | null {
  const ws = normalizeText(said).split(" ").filter(Boolean);
  if (said.includes("?") || !ws.length || ws.length > WORDS_MAX) return null;
  const main = ws.filter((w) => !BESIDE.has(w));
  if (main.length && main.every((w) => YES.has(w))) return "yes";
  return main.length && main.every((w) => NO.has(w)) ? "no" : null;
}

/** Whether his text is only an answer (a yes, a no or an option of `open`), even if nobody can tell to which question. */
export const answersOnly = (open: readonly Answerable[], said: string): boolean => wordOf(said) !== null || open.some((q) => typedAnswer(q, said) !== null);

/** What his typed text answers to the one open question, or null when it does not plainly answer it. */
export function typedAnswer(q: Answerable, said: string): string | null {
  const exact = q.options.find((o) => normalizeText(o) === normalizeText(said));
  if (exact) return exact;
  const word = wordOf(said);
  if (!word) return null;
  if (q.options.length) {
    const same = q.options.filter((o) => (word === "yes" ? YES : NO).has(normalizeText(o).split(" ")[0]!));
    return same.length === 1 ? same[0]! : word === "yes" ? q.recommend : null;
  }
  return isYesNo(q.text) ? said.trim() : word === "yes" ? q.recommend : null;
}

/** His whole message, without case and punctuation. Shared by Telegram and the message box, so both read the same words. */
const YES_TO_ALL = new Set(["ya semua", "ya semuanya", "iya semua", "iya semuanya", "setuju semua", "setuju semuanya", "yes to all", "yes all", "yes to all of them"]);
/** True when his whole message says yes to everything. */
export const isYesToAll = (text: string): boolean => !text.includes("?") && YES_TO_ALL.has(normalizeText(text));

/** What "ya semua" answers to `q`: the recommendation, else yes to a plain yes/no question; null = he must choose himself. */
export const acceptAnswer = (q: Answerable): string | null => q.recommend ?? (!q.options.length && isYesNo(q.text) ? "yes" : null);
