// The one search rule of Tasks and "My requests", shared by the host and the page: every word he typed must occur, in any case
// and any order. A word naming a task number ("5", "t5", "T-5", "#5") also matches a number that starts with it.

/** Longest search text that is read. */
export const SEARCH_MAX = 200;

export const searchWords = (q: string | null | undefined): string[] => (q ?? "").slice(0, SEARCH_MAX).toLowerCase().split(/\s+/).filter(Boolean);

/** The digits of a word that names a task number, else null. */
export const numberOf = (word: string): string | null => /^(?:#|t-?)?(\d+)$/i.exec(word)?.[1] ?? null;

/** Whether every word is in one of the texts or starts the number. No words: everything matches. */
export function matchesSearch(words: readonly string[], id: number | null | undefined, ...texts: (string | null | undefined)[]): boolean {
  if (!words.length) return true;
  const all = texts.join("\n").toLowerCase();
  return words.every((w) => {
    const number = id == null ? null : numberOf(w);
    return all.includes(w) || (number !== null && String(id).startsWith(number));
  });
}

/**
 * How SQLite asks whether a column holds `word`: `condition` follows the column name, `pattern` is bound to it. LIKE folds the
 * case of ASCII only, so any other word goes to GLOB with both cases of each letter.
 */
export function textTest(word: string): { condition: string; pattern: string } {
  if (/^[\x00-\x7f]*$/.test(word)) return { condition: "LIKE ? ESCAPE '\\'", pattern: `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%` };
  const either = (c: string): string => {
    const upper = c.toUpperCase();
    if (upper !== c && [...upper].length === 1) return `[${c}${upper}]`;
    return "*?[".includes(c) ? `[${c}]` : c;
  };
  return { condition: "GLOB ?", pattern: `*${[...word].map(either).join("")}*` };
}

/** `items` with those the number or title of which matches first, each group in the order it came: for lists with little room. */
export function titleFirst<T extends { id: number; title: string }>(q: string, items: readonly T[]): T[] {
  const words = searchWords(q);
  const rank = (t: T) => (matchesSearch(words, t.id, t.title) ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b));
}
