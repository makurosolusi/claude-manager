import { isCloseName, NO_AVOID, type NameAvoid } from "./manager.name.rules.ts";

// The people's names managers get with nameStyle "people" (T-1951, docs/plans/manager-people.md). Names only: the looks belong to the web part.

/** 100 common Indonesian names in their fixed order, a man and a woman in turn. */
export const PEOPLE: readonly string[] = [
  "malik", "lena", "fahmi", "lisa", "jun", "inno", "bayu", "amel", "rony", "april",
  "bagas", "aisyah", "nico", "zahra", "sayid", "nadia", "keano", "siti", "noah", "laras",
  "alit", "hana", "dimas", "dewi", "arif", "putri", "rizky", "ayu", "adit", "rina",
  "yoga", "maya", "hendra", "intan", "galih", "fitri", "reza", "nisa", "ilham", "rara",
  "fajar", "wulan", "surya", "citra", "wahyu", "kartika", "agus", "ratna", "budi", "sari",
  "andi", "indah", "joko", "mega", "eko", "bella", "dedi", "tiara", "rama", "salma",
  "rangga", "naila", "satria", "khadijah", "bima", "fatimah", "ivan", "aulia", "kevin", "syifa",
  "farhan", "annisa", "hafiz", "rahma", "yusuf", "halimah", "umar", "maryam", "zaki", "safira",
  "hasan", "alya", "ridho", "dinda", "teguh", "vina", "irfan", "tika", "aldi", "yuni",
  "gilang", "rini", "raka", "nurul", "tegar", "hanifah", "candra", "zulfa", "yudha", "keisha",
];

/** A call name as a person reads it: "surya" is "Surya"; one with a capital stays as it is. Stored names, ids and addresses stay lowercase. */
export const personName = (call: string): string => (/\p{Lu}/u.test(call) ? call : call.charAt(0).toUpperCase() + call.slice(1));

/** A stable 32-bit hash of `s` (FNV-1a), so the same manager id always starts at the same name. */
export function hashId(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** The person fixed to `id`: the face of a manager whose call name is not on the list. */
export const personOf = (id: string): string => PEOPLE[hashId(id) % PEOPLE.length]!;

/**
 * The first name from the seed's own person on that is not in `taken`, not reserved, not on a linked device and not easy to
 * mistake for a name in use. When none is left, closeness gives way first, then linked devices. With all taken: the first
 * name that is not reserved (the call name then gets a suffix).
 */
export function pickPerson(seed: string, taken: ReadonlySet<string>, avoid: NameAvoid = NO_AVOID): string {
  const start = hashId(seed) % PEOPLE.length;
  const free = [...PEOPLE.slice(start), ...PEOPLE.slice(0, start)].filter((n) => !taken.has(n) && !avoid.never.has(n));
  const used = [...taken];
  const nearLinked = closeToLinked(avoid.linked);
  const unlinked = free.filter((n) => !avoid.linked.has(n));
  return unlinked.find((n) => !nearLinked.has(n) && !used.some((u) => isCloseName(n, u))) ?? unlinked[0] ?? free[0] ?? PEOPLE.find((n) => !avoid.never.has(n)) ?? PEOPLE[0]!;
}

const nearCache = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();
/** The list's names close to a linked one, worked out once per set of linked names: the one-time move picks many times. */
function closeToLinked(linked: ReadonlySet<string>): ReadonlySet<string> {
  let near = nearCache.get(linked);
  if (!near) {
    const names = [...linked];
    near = new Set(PEOPLE.filter((p) => names.some((l) => isCloseName(p, l))));
    nearCache.set(linked, near);
  }
  return near;
}
