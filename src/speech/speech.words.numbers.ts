// Numbers as words, for Indonesian and English: whole numbers, digit by digit, decimals, ordinals and years.

export type WordLang = "id" | "en";

const ONES: Record<WordLang, readonly string[]> = {
  id: ["nol", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"],
  en: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"],
};
const TENS_EN = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: Record<WordLang, readonly (readonly [number, string])[]> = {
  id: [[1e12, "triliun"], [1e9, "miliar"], [1e6, "juta"], [1e3, "ribu"]],
  en: [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]],
};
/** A longer run of digits is an id, not an amount. */
const WHOLE_MAX_DIGITS = 15;

function below1000(n: number, lang: WordLang): string {
  if (lang === "en") {
    if (n >= 100) return `${ONES.en[Math.floor(n / 100)]} hundred${n % 100 ? ` ${below1000(n % 100, lang)}` : ""}`;
    if (n < 20) return ONES.en[n]!;
    return `${TENS_EN[Math.floor(n / 10)]}${n % 10 ? `-${ONES.en[n % 10]}` : ""}`;
  }
  if (n < 12) return ONES.id[n]!;
  if (n < 20) return `${ONES.id[n - 10]} belas`;
  if (n < 100) return `${ONES.id[Math.floor(n / 10)]} puluh${n % 10 ? ` ${ONES.id[n % 10]}` : ""}`;
  const head = n < 200 ? "seratus" : `${ONES.id[Math.floor(n / 100)]} ratus`;
  return n % 100 ? `${head} ${below1000(n % 100, lang)}` : head;
}

function amount(n: number, lang: WordLang): string {
  for (const [size, name] of SCALES[lang]) {
    if (n < size) continue;
    const times = Math.floor(n / size);
    const head = lang === "id" && size === 1e3 && times === 1 ? "seribu" : `${amount(times, lang)} ${name}`;
    return n % size ? `${head} ${amount(n % size, lang)}` : head;
  }
  return below1000(n, lang);
}

export const digitWords = (digits: string, lang: WordLang): string => [...digits].map((d) => ONES[lang][Number(d)]).join(" ");

/** A run of digits as one number; a leading zero or an over-long run is read digit by digit. */
export const wholeWords = (digits: string, lang: WordLang): string =>
  (digits.length > 1 && digits.startsWith("0")) || digits.length > WHOLE_MAX_DIGITS ? digitWords(digits, lang) : amount(Number(digits), lang);

/** A written number: grouped thousands, a decimal, or plain digits. `.` groups in `id` and `,` in `en`; the other is the decimal. */
export function numberWords(written: string, lang: WordLang): string {
  const group = lang === "id" ? "." : ",";
  const grouped = new RegExp(`^[1-9]\\d{0,2}(?:\\${group}\\d{3})+(?:[.,]\\d+)?$`).test(written);
  const [whole, part] = (grouped ? written.replaceAll(group, "") : written).split(/[.,]/) as [string, string?];
  const head = wholeWords(whole, lang);
  return part === undefined ? head : `${head} ${lang === "id" ? "koma" : "point"} ${digitWords(part, lang)}`;
}

const ORDINAL_EN: Readonly<Record<string, string>> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };

export function ordinalWords(n: string, lang: WordLang): string {
  const words = wholeWords(n, lang);
  if (lang === "id") return Number(n) === 1 ? "pertama" : `ke${words}`;
  return words.replace(/[a-z]+$/, (last) => ORDINAL_EN[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
}

/** A year as it is said: English splits 1900–2099 in two halves, outside 2000–2009. */
export function yearWords(year: string, lang: WordLang): string {
  const n = Number(year);
  if (lang === "id" || n < 1900 || n > 2099 || (n >= 2000 && n < 2010)) return wholeWords(year, lang);
  const low = n % 100;
  const tail = low === 0 ? "hundred" : low < 10 ? `oh ${amount(low, lang)}` : amount(low, lang);
  return `${amount(Math.floor(n / 100), lang)} ${tail}`;
}
