// The one search rule of Tasks and "My requests", shared by the host and the page: every word he typed must occur, in any case
// and any order. A task's number is found as "T-1553", "t1553" or "1553".

/** Longest search text that is read. */
export const SEARCH_MAX = 200;

export const searchWords = (q: string | null | undefined): string[] => (q ?? "").slice(0, SEARCH_MAX).toLowerCase().split(/\s+/).filter(Boolean);

/** Whether every word is in one of the texts or in the number. No words: everything matches. */
export function matchesSearch(words: readonly string[], id: number | null | undefined, ...texts: (string | null | undefined)[]): boolean {
  if (!words.length) return true;
  const all = [...texts, id == null ? "" : `T-${id} t${id}`].join("\n").toLowerCase();
  return words.every((w) => all.includes(w));
}

/** The `LIKE … ESCAPE '\'` pattern of one word. */
export const likeWord = (word: string): string => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
