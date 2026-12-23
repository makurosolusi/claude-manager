// What kind of work a request is, by its words, and the usual range of a kind (S8). Pure: the host, the server and the page use it.

export type RequestKind = "fix" | "build" | "look" | "write";
export interface UsualSample { kind: RequestKind; ms: number; usd?: number }
/** Low and high of the middle half: minutes and dollars. */
export interface Usual { min: [number, number]; usd?: [number, number] }
export type UsualByKind = Partial<Record<RequestKind, Usual>>;

/** English and Indonesian words he starts a request with. The first one in the text decides. */
const WORDS: Record<RequestKind, RegExp> = {
  fix: /^(fix(es|ed|ing)?|repair|bugs?|broken|crash(es)?|perbaiki|benahi|betulkan|rusak|error)$/,
  build: /^(build|add|create|make|implement|develop|redesign|buat(kan)?|tambah(kan)?|bangun|bikin|kembangkan|kerjakan)$/,
  look: /^(research|review|check|audit|compare|investigate|analy[sz]e|riset|periksa|cek|teliti|bandingkan|analisa|analisis|kaji)$/,
  write: /^(write|document|draft|translate|tulis(kan)?|terjemahkan|dokumentasikan)$/,
};
const KINDS = Object.keys(WORDS) as RequestKind[];

/** Null when no word says it: then nothing is claimed. */
export function requestKind(text: string): RequestKind | null {
  for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) for (const k of KINDS) if (WORDS[k].test(w)) return k;
  return null;
}

/** Fewer comparable requests say nothing. */
export const USUAL_MIN = 5;
/** A range whose high end is more than this many times its low end helps nobody. */
export const USUAL_SPREAD_MAX = 3;
/** Shorter work is no big piece, and needs no line. */
export const USUAL_BIG_MIN = 10;
const MINUTE_MS = 60_000;

/** The middle half of `values`, or null when there are too few or they are too far apart. */
function middle(values: readonly number[]): [number, number] | null {
  if (values.length < USUAL_MIN) return null;
  const v = values.toSorted((a, b) => a - b);
  const at = (q: number) => v[Math.round((v.length - 1) * q)]!;
  const [lo, hi] = [at(0.25), at(0.75)];
  return lo > 0 && hi / lo <= USUAL_SPREAD_MAX ? [lo, hi] : null;
}

/** What each kind usually takes; a kind that is small, rare or all over the place is left out. The cost needs as many priced ones. */
export function usualOf(samples: readonly UsualSample[]): UsualByKind {
  const out: UsualByKind = {};
  for (const k of KINDS) {
    const own = samples.filter((s) => s.kind === k);
    const min = middle(own.map((s) => s.ms / MINUTE_MS));
    if (!min || min[0] < USUAL_BIG_MIN) continue;
    const usd = middle(own.flatMap((s) => (s.usd === undefined ? [] : [s.usd])));
    out[k] = { min, ...(usd ? { usd } : {}) };
  }
  return out;
}
