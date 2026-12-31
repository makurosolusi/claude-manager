import type { WordLang } from "./speech.words.numbers.ts";

// The words of `spokenWords` as data: units, months, money, signs, abbreviations, letter names and keys.

export const MONTHS: Record<WordLang, readonly string[]> = {
  id: ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

/** Written unit → `id`, then `en` as one and as many. Case matters. */
export const UNITS: Readonly<Record<string, readonly [string, string, string]>> = {
  ms: ["milidetik", "millisecond", "milliseconds"],
  s: ["detik", "second", "seconds"],
  KB: ["kilobait", "kilobyte", "kilobytes"],
  kB: ["kilobait", "kilobyte", "kilobytes"],
  MB: ["megabait", "megabyte", "megabytes"],
  GB: ["gigabait", "gigabyte", "gigabytes"],
  TB: ["terabait", "terabyte", "terabytes"],
  "KB/s": ["kilobait per detik", "kilobyte per second", "kilobytes per second"],
  "MB/s": ["megabait per detik", "megabyte per second", "megabytes per second"],
  "kbit/s": ["kilobit per detik", "kilobit per second", "kilobits per second"],
  kbps: ["kilobit per detik", "kilobit per second", "kilobits per second"],
  "Mbit/s": ["megabit per detik", "megabit per second", "megabits per second"],
  Mbps: ["megabit per detik", "megabit per second", "megabits per second"],
  "Gbit/s": ["gigabit per detik", "gigabit per second", "gigabits per second"],
  Gbps: ["gigabit per detik", "gigabit per second", "gigabits per second"],
  fps: ["frame per detik", "frame per second", "frames per second"],
  px: ["piksel", "pixel", "pixels"],
  Hz: ["hertz", "hertz", "hertz"],
  kHz: ["kilohertz", "kilohertz", "kilohertz"],
  MHz: ["megahertz", "megahertz", "megahertz"],
  GHz: ["gigahertz", "gigahertz", "gigahertz"],
  "km/h": ["kilometer per jam", "kilometer per hour", "kilometers per hour"],
  "km/jam": ["kilometer per jam", "kilometer per hour", "kilometers per hour"],
  km: ["kilometer", "kilometer", "kilometers"],
  cm: ["sentimeter", "centimeter", "centimeters"],
  mm: ["milimeter", "millimeter", "millimeters"],
  kg: ["kilogram", "kilogram", "kilograms"],
  ml: ["mililiter", "milliliter", "milliliters"],
  mAh: ["miliampere jam", "milliamp hour", "milliamp hours"],
  kW: ["kilowatt", "kilowatt", "kilowatts"],
  dB: ["desibel", "decibel", "decibels"],
  "°C": ["derajat selsius", "degree Celsius", "degrees Celsius"],
  "°F": ["derajat fahrenheit", "degree Fahrenheit", "degrees Fahrenheit"],
  "°": ["derajat", "degree", "degrees"],
};

/** Currency mark → `id`, then `en` as one and as many. */
export const MONEY: Readonly<Record<string, readonly [string, string, string]>> = {
  Rp: ["rupiah", "rupiah", "rupiah"],
  IDR: ["rupiah", "rupiah", "rupiah"],
  US$: ["dolar", "dollar", "dollars"],
  $: ["dolar", "dollar", "dollars"],
  USD: ["dolar", "dollar", "dollars"],
  "€": ["euro", "euro", "euros"],
  EUR: ["euro", "euro", "euros"],
  "£": ["pound", "pound", "pounds"],
};

export const SCALE_WORDS: Record<WordLang, Readonly<Record<string, string>>> = {
  id: { rb: "ribu", ribu: "ribu", k: "ribu", jt: "juta", juta: "juta", M: "miliar", miliar: "miliar", triliun: "triliun" },
  en: { rb: "thousand", ribu: "thousand", k: "thousand", thousand: "thousand", jt: "million", juta: "million", M: "million", million: "million", miliar: "billion", B: "billion", billion: "billion", triliun: "trillion", trillion: "trillion" },
};

/** Comparison signs that stand before a number. */
export const BEFORE_NUMBER: Readonly<Record<string, Record<WordLang, string>>> = {
  "<=": { id: "maksimal", en: "at most" },
  ">=": { id: "minimal", en: "at least" },
  "≤": { id: "maksimal", en: "at most" },
  "≥": { id: "minimal", en: "at least" },
  "<": { id: "kurang dari", en: "less than" },
  ">": { id: "lebih dari", en: "more than" },
  "~": { id: "sekitar", en: "about" },
  "≈": { id: "sekitar", en: "about" },
  "±": { id: "kurang lebih", en: "plus or minus" },
};

export const KEYS: Readonly<Record<string, Record<WordLang, string>>> = {
  control: { id: "kontrol", en: "Control" },
  ctrl: { id: "kontrol", en: "Control" },
  "⌃": { id: "kontrol", en: "Control" },
  option: { id: "option", en: "Option" },
  "⌥": { id: "option", en: "Option" },
  alt: { id: "alt", en: "Alt" },
  command: { id: "command", en: "Command" },
  cmd: { id: "command", en: "Command" },
  "⌘": { id: "command", en: "Command" },
  shift: { id: "shift", en: "Shift" },
  "⇧": { id: "shift", en: "Shift" },
  ",": { id: "koma", en: "comma" },
  ".": { id: "titik", en: "period" },
  "/": { id: "garis miring", en: "slash" },
  "+": { id: "plus", en: "plus" },
};

const NAMES_ID = "a be ce de e ef ge ha i je ka el em en o pe ki er es te u ve we eks ye zet".split(" ");
/** The Indonesian names of the letters of `word`. */
export const letterNames = (word: string): string => [...word.toUpperCase()].map((c) => NAMES_ID[c.charCodeAt(0) - 65] ?? c).join(" ");

/** Capitals said as English letters, in Indonesian spelling; then the Indonesian ones that have a vowel. */
export const CAPITALS: Readonly<Record<string, string>> = {
  API: "a pi ai", UI: "yu ai", UX: "yu eks", URL: "yu ar el", QA: "kiu e", AI: "e ai", CPU: "si pi yu", GPU: "ji pi yu",
  PDF: "pi di ef", USB: "yu es bi", TV: "ti vi", IP: "ai pi", TCP: "ti si pi", HTML: "eich ti em el", CSS: "si es es",
  CI: "si ai", CLI: "si el ai", MCP: "em si pi", PR: "pi ar", OS: "o es", iOS: "ai o es", macOS: "mek o es", ID: "ai di",
  SSD: "es es di", VPN: "vi pi en", SSH: "es es eich", DNS: "di en es", HTTP: "eich ti ti pi", HTTPS: "eich ti ti pi es",
  SDK: "es di kei", TTS: "ti ti es", PNG: "pi en ji",
  BRI: "be er i", WIB: "we i be",
};

/** Short words; `dot` = only when written with its full stop. */
export const SHORT_WORDS: Record<WordLang, readonly { short: string; long: string; dot?: boolean }[]> = {
  id: [
    { short: "dll", long: "dan lain-lain" },
    { short: "dsb", long: "dan sebagainya" },
    { short: "dst", long: "dan seterusnya" },
    { short: "yg", long: "yang" },
    { short: "dgn", long: "dengan" },
    { short: "utk", long: "untuk" },
    { short: "tsb", long: "tersebut" },
    { short: "hlm", long: "halaman", dot: true },
    { short: "vs", long: "versus" },
    { short: "mis", long: "misalnya", dot: true },
  ],
  en: [
    { short: "e\\.g", long: "for example", dot: true },
    { short: "i\\.e", long: "that is", dot: true },
    { short: "etc", long: "et cetera", dot: true },
    { short: "vs", long: "versus" },
  ],
};
