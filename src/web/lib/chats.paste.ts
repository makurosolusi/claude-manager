// Finds the two numbers of a Telegram app registration in what he copied from my.telegram.org/apps. Nothing is kept or logged.

export interface Registration { id: number | null; hash: string | null }

const ID_LABEL = /App\s+api_id/i;
const ID_LABELLED = /App\s+api_id\s*:?\s*(\d{1,12})(?!\d)/i;
const HASH_LABEL = /App\s+api_hash/i;
const HASH_LABELLED = /App\s+api_hash\s*:?\s*([0-9a-f]{32})(?![0-9a-z])/i;
const ID_LINE = /^[ \t]*(\d{4,12})[ \t\r]*$/gm;
const HASH_WORD = /(?<![0-9a-z])([0-9a-f]{32})(?![0-9a-z])/gi;

/** The one value of the pattern; null when there is none, or two different ones. */
function only(text: string, pattern: RegExp): string | null {
  const found = new Set(Array.from(text.matchAll(pattern), (m) => m[1]!.toLowerCase()));
  return found.size === 1 ? [...found][0]! : null;
}

/** Behind its label where the page has that label (dots there mean not found); else the one that stands alone. */
export function readRegistration(text: string): Registration {
  const id = ID_LABEL.test(text) ? ID_LABELLED.exec(text)?.[1] : only(text, ID_LINE);
  const hash = HASH_LABEL.test(text) ? HASH_LABELLED.exec(text)?.[1] : only(text, HASH_WORD);
  return { id: Number(id ?? 0) || null, hash: hash?.toLowerCase() ?? null };
}
