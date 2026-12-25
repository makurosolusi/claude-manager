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

/** The `LIKE … ESCAPE '\'` pattern of one word. */
export const likeWord = (word: string): string => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
