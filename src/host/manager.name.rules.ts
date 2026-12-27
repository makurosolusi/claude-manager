import { PERSONAS } from "../roles/roles.persona.ts";
import { MANAGER_NAMES } from "../web/lib/division.persona.ts";

// What makes a manager's name easy to mistake (T-1967, docs/plans/manager-names-safe.md). Pure: the readers of the owner's
// name and the linked devices are in manager.name.avoid.ts.

/** Names no automatic name may be (`never`), and names it should stay away from (`linked`: managers on linked devices). */
export interface NameAvoid { never: ReadonlySet<string>; linked: ReadonlySet<string> }

/** The agents' own nicknames, lowercase. */
export const AGENT_NAMES: ReadonlySet<string> = new Set([...Object.values(PERSONAS).map((p) => p.nickname), ...MANAGER_NAMES].map((n) => n.toLowerCase()));

export const NO_AVOID: NameAvoid = { never: AGENT_NAMES, linked: new Set() };

/**
 * Words the owner writes without meaning a manager: names that are also everyday words, and common words a linked device
 * could use as a name. Saying one alone names nobody.
 */
export const ORDINARY_WORDS: ReadonlySet<string> = new Set([
  "indah", "april", "mega", "intan", "sari", "citra", "surya", "fajar", "wahyu", "budi", "ayu", "putri", "dewi", "maya", "laras",
  "alit", "arif", "rizky", "wulan", "tiara", "bella", "satria", "aulia", "rahma", "ridho", "teguh", "tegar", "candra", "ilham",
  "yoga", "dinda", "safira", "kartika", "ratna", "jun",
  "yang", "dan", "di", "ke", "dari", "ini", "itu", "ada", "apa", "aku", "saya", "anda", "kami", "kita", "dia", "bisa", "mau",
  "sudah", "belum", "tidak", "jangan", "tolong", "buat", "cek", "kirim", "lihat", "untuk", "dengan", "atau", "jika", "kalau",
  "juga", "saja", "lagi", "akan", "harus", "baru", "semua", "ya",
  "the", "and", "to", "of", "in", "is", "it", "on", "for", "please", "can", "you", "me", "my", "we", "be", "do", "so", "no", "yes", "ok", "oke",
]);

/** The words of `s` that can be a name, lowercased. */
export const wordsOf = (s: string): string[] => s.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

/** True when two different names are easy to mistake: one holds the other, or they are one letter apart. */
export function isCloseName(a: string, b: string): boolean {
  if (a === b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.includes(short)) return true;
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  // one letter swapped for another (same length), or one letter added
  return short.slice(i + (short.length === long.length ? 1 : 0)) === long.slice(i + 1);
}
