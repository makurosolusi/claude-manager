import { ENGLISH_WORDS } from "./speech.words.english.ts";
import { digitWords, numberWords, ordinalWords, wholeWords, type WordLang, yearWords } from "./speech.words.numbers.ts";
import { BEFORE_NUMBER, CAPITALS, KEYS, letterNames, MONEY, MONTHS, SCALE_WORDS, SHORT_WORDS, UNITS } from "./speech.words.tables.ts";

// Text as plain words for the voice, which knows letters only. Ordered steps: an earlier one keeps a later one off its text.

type Step = (text: string, lang: WordLang) => string;

/** A comma to be placed, and a gap left by something dropped: settled at the end, so two never meet. */
const COMMA = "\u0001";
const GAP = "\u0002";
const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const escape = (s: string) => s.replace(/[$/.]/g, "\\$&");
const either = (keys: string[]) => keys.sort((a, b) => b.length - a.length).map(escape).join("|");
const UNIT = either(Object.keys(UNITS));
const CURRENCY = either(Object.keys(MONEY));

/** Signs whose meaning needs the digits that the later steps turn into words. */
const beforeNumbers: Step = (text, lang) =>
  text
    .replace(/(?<![\p{L}\d])([A-Z])\+\+/gu, (_, c: string) => `${lang === "id" ? letterNames(c) : c} plus plus`)
    .replace(/(\d%?(?:\s?\p{L}{1,4})?)\s*(?:→|->|=>)\s*(?=[~<>]?\s?(?:Rp|\$)?\d)/gu, `$1 ${lang === "id" ? "menjadi" : "to"} `)
    .replace(/(<=|>=|[≤≥<>~≈±])\s?(?=(?:Rp\s?|US\$\s?|[$€£])?\d)/g, (_, sign: string) => `${BEFORE_NUMBER[sign]![lang]} `)
    .replace(/(?<=^|[\s(=:])[-−](?=(?:Rp\s?|US\$\s?|[$€£])?\d)/g, "minus ")
    .replace(/(\d)\s*\+\s*(?=\d)/g, `$1 ${lang === "id" ? "tambah" : "plus"} `)
    .replace(/\b(no)\.(?=\s*\d)/gi, lang === "id" ? "nomor" : "number");

function keyWords(key: string, lang: WordLang): string {
  const known = KEYS[key.toLowerCase()];
  if (known) return known[lang];
  const [, letter, digits] = /^([A-Za-z]?)(\d*)$/.exec(key) ?? [];
  if (letter === undefined) return key;
  return [letter && (lang === "id" ? letterNames(letter) : letter.toUpperCase()), digits && wholeWords(digits, lang)].filter(Boolean).join(" ");
}

const SHORTCUT = /(?<!\p{L})(?:(?:(?:Control|Ctrl|Option|Alt|Command|Cmd|Shift)\s?\+\s?)+(?:[A-Za-z0-9]+|[,./+])|[⌘⌥⌃⇧]+(?:\s?\+?\s?(?:[A-Za-z0-9]+|[,./]))?)/gu;
const shortcuts: Step = (text, lang) =>
  text.replace(SHORTCUT, (m) => (m.match(/[⌘⌥⌃⇧]|[A-Za-z0-9]+|(?<=\+\s?)[,./+]|[,./]$/g) ?? []).map((k) => keyWords(k, lang)).join(" "));

const dates: Step = (text, lang) => {
  const spoken = (m: string, y: string, month: string, day: string) => {
    const name = MONTHS[lang][Number(month) - 1];
    if (!name || Number(day) < 1 || Number(day) > 31) return m;
    const d = String(Number(day));
    return lang === "id" ? `${wholeWords(d, lang)} ${name} ${yearWords(y, lang)}` : `${name} ${ordinalWords(d, lang)}, ${yearWords(y, lang)}`;
  };
  return text
    .replace(/(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g, spoken)
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, (m, d: string, mo: string, y: string) =>
      lang === "id" ? spoken(m, y, mo, d) : `${wholeWords(String(Number(d)), lang)}, ${wholeWords(String(Number(mo)), lang)}, ${yearWords(y, lang)}`);
};

const money: Step = (text, lang) => {
  const say = (mark: string, amount: string, scale?: string, per?: string) => {
    const value = amount.replace(/[.,]00$/, "");
    const names = MONEY[mark]!;
    const name = lang === "id" ? names[0] : names[value === "1" && !scale ? 1 : 2];
    return [numberWords(value, lang), scale && SCALE_WORDS[lang][scale], name, per && `per ${per}`].filter(Boolean).join(" ");
  };
  const scales = either(Object.keys(SCALE_WORDS[lang]));
  return text
    .replace(new RegExp(`(?<!\\p{L})(${CURRENCY})\\.?\\s?(${NUM})(?:\\s?(${scales})(?!\\p{L}))?(?:,-)?(?:/(\\p{L}+))?`, "gu"), (_, mark: string, n: string, scale?: string, per?: string) => say(mark, n, scale, per))
    .replace(new RegExp(`(?<![\\p{L}\\d.,])(${NUM})\\s?(USD|EUR|IDR)(?!\\p{L})(?:/(\\p{L}+))?`, "gu"), (_, n: string, mark: string, per?: string) => say(mark, n, undefined, per));
};

/** What follows an amount, also as the first end of a range. */
const followedBy = (what: string) => new RegExp(`^(?:\\s?[–-]\\s?\\d+(?:[.,]\\d+)?)?\\s?(?:%|(?:${what})(?!\\p{L}))`, "u");
/** "12.50" before a written unit or % is no time. */
const UNIT_AFTER = followedBy(UNIT);
/** "1.5" before these words too is no version; a clock reading may stand before them ("pukul 08.30 hari ini"). */
const AMOUNT_AFTER = followedBy(`${UNIT}|detik|menit|jam|hari|minggu|bulan|tahun|kali|persen|ribu|juta|miliar|triliun|meter|liter|gram|kilometer|kilogram|derajat|rupiah|dolar`);
const VERSION_WORD = /(?:\b(?:versi|version|v|macOS|iOS|Windows|Android|Bun|Node|Chrome))\s*$/i;
const CLOCK_WORD = /\b(?:pukul|jam)\s+$/i;
const ZONE = /^\s?(?:WIB|WITA|WIT)\b/;
const CLOCK = String.raw`(?:[01]?\d|2[0-4])[.:][0-5]\d`;

/** `hh:mm` is always a time; `hh.mm` needs something that says so. */
function isTime(written: string, before: string, after: string): boolean {
  if (!new RegExp(`^${CLOCK}$`).test(written)) return false;
  if (written.includes(":")) return true;
  if (UNIT_AFTER.test(after)) return false;
  return CLOCK_WORD.test(before) || ZONE.test(after) || (written.indexOf(".") === 2 && !VERSION_WORD.test(before));
}

const versions: Step = (text, lang) =>
  text.replace(/(?<![\p{L}\d.,])([vV])?(\d+(?:\.\d+)+)(?!\d)/gu, (m, v: string | undefined, written: string, at: number) => {
    const before = text.slice(Math.max(0, at - 12), at);
    const after = text.slice(at + m.length, at + m.length + 24);
    const parts = written.split(".");
    const named = !!v || /\b(?:versi|version)\s+$/i.test(before);
    if (!named) {
      if (lang === "id" && /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(written)) return m;
      if (parts.length === 2 && (lang === "en" || isTime(written, before, after) || (AMOUNT_AFTER.test(after) && !VERSION_WORD.test(before)))) return m;
    }
    const spoken = parts.map((p) => wholeWords(p, lang)).join(lang === "id" ? " titik " : " point ");
    return v && !/\b(?:versi|version)\s+$/i.test(before) ? `${lang === "id" ? "versi" : "version"} ${spoken}` : spoken;
  });

function clock(written: string, lang: WordLang): string {
  const [h, m] = written.split(/[.:]/) as [string, string];
  const hour = wholeWords(String(Number(h)), lang);
  const min = Number(m);
  if (min === 0) return lang === "id" ? hour : `${hour} o'clock`;
  if (min < 10) return `${hour} ${lang === "id" ? "lewat" : "oh"} ${wholeWords(String(min), lang)}`;
  return `${hour} ${wholeWords(m, lang)}`;
}

const times: Step = (text, lang) => {
  const lead = (before: string) => (lang === "id" && !CLOCK_WORD.test(before) ? "pukul " : "");
  const ranged = text.replace(new RegExp(`(?<![\\d.:,])(${CLOCK})\\s?(?:[–-]|s/d)\\s?(${CLOCK})(?![\\d:])`, "g"), (m, a: string, b: string, at: number, all: string) => {
    const before = all.slice(Math.max(0, at - 12), at);
    if (!isTime(a, before, "") && !isTime(b, before, all.slice(at + m.length, at + m.length + 24))) return m;
    return `${lead(before)}${clock(a, lang)} ${lang === "id" ? "sampai" : "to"} ${clock(b, lang)}`;
  });
  return ranged.replace(/(?<![\d.:,])\d{1,2}[.:]\d{2}(?![\d:]|\.\d)/g, (m, at: number, all: string) => {
    const before = all.slice(Math.max(0, at - 12), at);
    return isTime(m, before, all.slice(at + m.length, at + m.length + 24)) ? lead(before) + clock(m, lang) : m;
  });
};

/** Only the dash: the two numbers stay for the later steps. A leading zero or a longer chain is a phone number or an id. */
const ranges: Step = (text, lang) =>
  text.replace(new RegExp(`(?<![\\p{L}\\d.,-])(?!0\\d)((?:${NUM})%?)\\s?[–-]\\s?(?=(?:${NUM})(?![\\d-]))`, "gu"), `$1 ${lang === "id" ? "sampai" : "to"} `);

const percents: Step = (text, lang) =>
  text.replace(new RegExp(`(${NUM})\\s?%`, "g"), (_, n: string) => `${numberWords(n, lang)} ${lang === "id" ? "persen" : "percent"}`);

const units: Step = (text, lang) =>
  text.replace(new RegExp(`(?<![\\p{L}\\d.,])(${NUM})(\\s?)(${UNIT})(?![\\p{L}\\d])`, "gu"), (m, n: string, space: string, unit: string) => {
    if (unit === "s" && space) return m; // "5 s" may be anything
    const names = UNITS[unit]!;
    return `${numberWords(n, lang)} ${lang === "id" ? names[0] : names[n === "1" ? 1 : 2]}`;
  });

const multiplied: Step = (text, lang) =>
  text
    .replace(/(\d)\s?[x×]\s?(?=\d)/g, `$1 ${lang === "id" ? "kali" : "by"} `)
    .replace(new RegExp(`(${NUM})\\s?[x×](?![\\p{L}\\d])`, "gu"), (_, n: string) => `${numberWords(n, lang)} ${lang === "id" ? "kali" : "times"}`);

const ordinals: Step = (text, lang) =>
  lang === "id"
    ? text.replace(/(?<!\p{L})(k)e-(\d+)/giu, (_, k: string, n: string) => {
        const word = ordinalWords(n, lang);
        return k === "K" ? word[0]!.toUpperCase() + word.slice(1) : word;
      })
    : text.replace(/(?<![\p{L}\d.,])(\d+)(?:st|nd|rd|th)(?!\p{L})/gu, (_, n: string) => ordinalWords(n, lang));

const FRACTIONS: Record<WordLang, Readonly<Record<string, string>>> = {
  id: { "1/2": "setengah", "1/4": "seperempat", "3/4": "tiga perempat", "24/7": "dua puluh empat tujuh" },
  en: { "1/2": "one half", "1/4": "one quarter", "3/4": "three quarters", "24/7": "twenty-four seven" },
};
const fractions: Step = (text, lang) =>
  text.replace(/(?<![\d/.,])(\d+)\/(\d+)(?![\d/])/g, (m, a: string, b: string) => {
    const between = Number(a) <= Number(b) ? (lang === "id" ? "dari" : "out of") : "per";
    return FRACTIONS[lang][m] ?? `${wholeWords(a, lang)} ${between} ${wholeWords(b, lang)}`;
  });

const PHONE = /(?<![\p{L}\d.,:])(?:\+\d{1,3}(?:[ -]\d{2,})+|\+\d{8,}|0\d+(?:[ -]\d{2,})*|\d{3,}(?:-\d{3,}){2,}|\d{16,})(?![\p{L}\d]|[.,]\d)/gu;
const phones: Step = (text, lang) =>
  text.replace(PHONE, (m) => (m.startsWith("+") ? "plus " : "") + (m.match(/\d+/g) ?? []).map((g) => digitWords(g, lang)).join(", "));

/** Letters and numbers written as one ("M1", "5G", "1080p") are said apart. */
const lettered: Step = (text, lang) => {
  const name = (letters: string) => (lang === "id" && (letters.length === 1 || (letters.length < 4 && !/[aeiou]/i.test(letters))) ? letterNames(letters) : letters);
  return text
    .replace(/(?<!\p{L})(\p{L}+)(?=\d)/gu, (_, l: string) => `${name(l)} `)
    .replace(/(\d)(\p{L}+)/gu, (_, d: string, l: string) => `${d} ${name(l)}`);
};

const plainNumbers: Step = (text, lang) =>
  text.replace(new RegExp(NUM, "g"), (n) => (/^\d{4}$/.test(n) ? yearWords(n, lang) : numberWords(n, lang)));

const signs: Step = (text, lang) => {
  const id = lang === "id";
  return text
    .replace(/(?<!\p{L})s\/d(?!\p{L})/gu, id ? "sampai dengan" : "until")
    .replace(/\b(dan|and)\/(atau|or)\b/gi, "$1 $2")
    .replace(/(\p{L}{2,})\/(?=\p{L}{2,})/gu, `$1${COMMA}`)
    .replace(/\s?&\s?/g, id ? " dan " : " and ")
    .replace(/\s?=\s?/g, id ? " sama dengan " : " equals ")
    .replace(/(?<=\S)(?:\+\s*|\s+\+\s+)(?=\S)/g,id ? " tambah " : " plus ")
    .replace(/\+/g, `${GAP}plus${GAP}`)
    .replace(/\s-\s|[—–();›•→]/g, COMMA)
    .replace(/[\p{Extended_Pictographic}️‍\/%=~≈×<>≥≤±#@°$€£⌘⌥⌃⇧]/gu, GAP);
};

const shortWords: Step = (text, lang) =>
  SHORT_WORDS[lang].reduce((s, { short, long, dot }) => {
    const re = new RegExp(`(?<![\\p{L}.])${short}${dot ? "\\." : "(?![\\p{L}])\\.?"}`, "giu");
    // The full stop of the short word may also be the one of the sentence.
    return s.replace(re, (m, at: number, all: string) => long + (m.endsWith(".") && /^\s*$|^\s+\p{Lu}/u.test(all.slice(at + m.length)) && short !== "hlm" ? "." : ""));
  }, text);

const capitals: Step = (text, lang) =>
  lang !== "id"
    ? text
    : text.replace(/(?<!\p{L})(iOS|macOS|[A-Z]{2,})(s?)(?!\p{L})/gu, (m, word: string, s: string) => {
        const known = CAPITALS[word] ?? (word.length <= 5 && !/[AEIOU]/.test(word) ? letterNames(word) : undefined);
        return known ? known + s : m;
      });

const english: Step = (text, lang) =>
  lang !== "id"
    ? text
    : text.replace(/(?<!\p{L})wi-fi(?!\p{L})|\p{L}+/giu, (word) => {
        const low = word.toLowerCase();
        if (Object.hasOwn(ENGLISH_WORDS, low)) return ENGLISH_WORDS[low]!;
        const one = low.slice(0, -1);
        return low.endsWith("s") && Object.hasOwn(ENGLISH_WORDS, one) ? `${ENGLISH_WORDS[one]}s` : word;
      });

const STEPS: readonly Step[] = [
  beforeNumbers, shortcuts, dates, money, versions, times, ranges, percents, units, multiplied, ordinals, fractions, phones,
  lettered, plainNumbers, signs, shortWords, capitals, english,
];

/** Places the pending commas and closes the gaps; text without either is left as it is. */
const settle = (text: string): string =>
  text
    .replace(/[ \t]*\u0001[ \t\u0001\u0002]*/g, (m, at: number, all: string) => {
      const before = all.slice(0, at).replace(/[\u0002 \t]+$/, "").slice(-1);
      const next = all[at + m.length] ?? "";
      if (/^[,.!?:]?$/.test(next) || next === "\n") return "";
      if (before === "" || before === "\n") return "";
      return /[,.!?:]/.test(before) ? " " : ", ";
    })
    .replace(/[ \t]*\u0002[ \t\u0002]*/g, (m, at: number, all: string) => {
      const next = all[at + m.length] ?? "";
      return at === 0 || /^[,.!?:\n]?$/.test(next) ? "" : " ";
    });

/** `text` as plain words of `lang` (`id`, `ms` or `en`); any other language comes back unchanged. */
export function spokenWords(text: string, lang: string): string {
  const base = lang.toLowerCase().split(/[-_]/)[0];
  const to: WordLang | null = base === "id" || base === "ms" ? "id" : base === "en" ? "en" : null;
  if (!to) return text;
  return settle(STEPS.reduce((s, step) => step(s, to), text));
}
