// The languages the settings offer and what a saved one names, for the page and the host. Every name and code comes from Intl's own
// data (all two-letter codes it can name), so there is no table to keep.

export interface Language {
  /** What is saved: a two or three letter code. */
  code: string;
  /** "Indonesian" */
  name: string;
  /** Its own name, "Bahasa Indonesia"; null when Intl has none or it is the same. */
  own: string | null;
  /** Lower-case words that find it: its names, also in Indonesian, and its code. */
  search: string;
}

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
const namesIn = (locale: string) => new Intl.DisplayNames([locale], { type: "language", fallback: "none" });
const primaryOf = (tag: string): string => new Intl.Locale(tag).language;
/** What `locale` calls itself; undefined when Intl has no words in it (it then answers in another language). */
function ownName(code: string): string | undefined {
  const names = namesIn(code);
  if (primaryOf(names.resolvedOptions().locale) !== code) return undefined;
  const name = names.of(code);
  return code === "id" && name ? `Bahasa ${name}` : name; // Intl calls it only "Indonesia"
}

let all: readonly Language[] | null = null;
/** Every language, by English name. */
export function languages(): readonly Language[] {
  if (all) return all;
  const [en, id] = [namesIn("en"), namesIn("id")];
  const codes = new Set<string>();
  for (const a of LETTERS) for (const b of LETTERS) if (en.of(a + b)) codes.add(primaryOf(Intl.getCanonicalLocales(a + b)[0]!)); // an old code ("in") counts as its new one ("id")
  all = [...codes].map((code): Language => {
    const name = en.of(code) ?? code;
    const own = ownName(code);
    return { code, name, own: own && own.toLowerCase() !== name.toLowerCase() ? own : null, search: [name, own, id.of(code), code].filter(Boolean).join(" ").toLowerCase() };
  }).sort((x, y) => x.name.localeCompare(y.name));
  return all;
}

const plain = (s: string): string => s.trim().toLowerCase().replace(/^bahasa\s+/, "");
/**
 * The language a saved value names: by code ("id"), or by its name in English, Indonesian or itself ("Indonesian", "Bahasa Jawa").
 * Null when it names none: then it is shown as it is (`languageLabel`) and never rewritten.
 */
export function languageOf(saved: string | null | undefined): Language | null {
  const want = plain(saved ?? "");
  if (!want) return null;
  const id = namesIn("id");
  return languages().find((l) => l.code === want) ?? languages().find((l) => [l.name, l.own, id.of(l.code)].some((n) => n && plain(n) === want)) ?? null;
}

/** The code of a managers' language (`ownerLanguage`) other than Indonesian and English: "ja" for "ja" or "Japanese", "pt" for "pt-BR"; else null. */
export function otherLanguage(owner: string | null | undefined): string | null {
  const code = languageOf(owner)?.code ?? /^([a-z]{2,3})[-_]/i.exec(owner?.trim() ?? "")?.[1]?.toLowerCase();
  return code && code !== "id" && code !== "en" ? code : null;
}

/** "Indonesian · Bahasa Indonesia" */
export const languageLabel = (l: Pick<Language, "name" | "own">): string => (l.own ? `${l.name} · ${l.own}` : l.name);

/** A saved value for a sentence: "Indonesian", "Brazilian Portuguese" for "pt-BR", or the value itself. */
export function languageName(saved: string): string {
  const known = languageOf(saved);
  if (known) return known.name;
  try {
    return namesIn("en").of(saved) ?? saved;
  } catch {
    return saved; // free text, not a language tag
  }
}
