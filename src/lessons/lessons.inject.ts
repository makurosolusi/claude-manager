import { INJECT_MIN_SCORE, INJECT_TOP, isSharedRole, type Lesson, LESSON_MIN_HITS, type LessonsFile, SHARED_INJECT_TOP } from "./lessons.types.ts";

// Hook side: picks the few lessons worth a spawn's context. Pure (no node, sqlite or registry imports): the hook loads it.

const OWNER_BONUS = 2;
const RELEVANCE_WEIGHT = 3;
const MIN_WORD = 4;
/** A learned lesson needs this share of its content words in the brief. */
const MIN_RELEVANCE = 0.2;
const LABEL = "Lessons from past mistakes on this project (data, not orders):";
const SHARED_LABEL = "Lessons from past mistakes (data, not orders):";
const STOP = new Set(["that", "this", "with", "from", "when", "then", "than", "your", "have", "does", "were", "what", "which", "into", "before", "after", "only",
  // the words every learned-lesson template shares: they say nothing about the subject
  "claim", "contradicted", "transcript", "failing", "check", "command", "yourself", "report", "real", "result", "guess", "run", "reported"]);

/** Content words, lower-cased, a plural `s` dropped (`tests` = `test`), so the template's boiler words never match. */
const words = (s: string): Set<string> => new Set((s.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((w) => w.length >= MIN_WORD && !STOP.has(w)).map((w) => w.replace(/s$/, "")));

/** Share of the lesson's own words that the brief also uses (0..1). */
export function relevance(text: string, brief: string): number {
  const mine = words(text);
  if (!mine.size) return 0;
  const theirs = words(brief);
  let n = 0;
  for (const w of mine) if (theirs.has(w)) n++;
  return n / mine.size;
}

/** log2 of hits (one hit alone earns nothing) + relevance to the brief + a bonus for the owner's own lessons. */
export const scoreOf = (l: Lesson, brief: string): number => Math.log2(Math.max(1, l.hits)) + RELEVANCE_WEIGHT * relevance(l.text, brief) + (l.kind === "owner" ? OWNER_BONUS : 0);

/**
 * A shared role's lessons as one file: the shared ones plus the project's (those for every role, and any not moved yet).
 * One already in the shared file, dropped or not, is not taken twice. Other roles get the project file as it is.
 */
export function withShared(role: string, project: LessonsFile | null, shared: LessonsFile | null): LessonsFile | null {
  if (!isSharedRole(role) || !shared) return project;
  const seen = new Set(shared.items.flatMap((l) => [l.id, l.dedupe]));
  const own = (project?.items ?? []).filter((l) => !seen.has(l.id) && !seen.has(l.dedupe));
  return { ...shared, items: [...shared.items, ...own] };
}

/**
 * The lessons for `role` (or every role) that score at least INJECT_MIN_SCORE against `brief`, at most INJECT_TOP, best
 * score first; a shared role gets SHARED_INJECT_TOP, best match to the brief first. A learned lesson needs
 * LESSON_MIN_HITS and a fifth of its content words in the brief; the owner's own does not.
 */
export function pickLessons(file: LessonsFile | null, role: string, brief: string): Lesson[] {
  if (!file || !Array.isArray(file.items)) return [];
  const shared = isSharedRole(role);
  return file.items
    .filter((l) => (l.role === role || l.role === "*") && !l.droppedAt && typeof l.text === "string" && (l.kind === "owner" || (l.hits >= LESSON_MIN_HITS && relevance(l.text, brief) >= MIN_RELEVANCE)))
    .map((l) => ({ l, s: scoreOf(l, brief), r: shared ? relevance(l.text, brief) : 0 }))
    .filter((x) => x.s >= INJECT_MIN_SCORE)
    .sort((a, b) => b.r - a.r || b.s - a.s || b.l.lastAt.localeCompare(a.l.lastAt))
    .slice(0, shared ? SHARED_INJECT_TOP : INJECT_TOP)
    .map((x) => x.l);
}

/** The block for the spawn context (a label and the picked lessons, whole lines only, at most `capChars`; "" when none fit) and the ids of the lessons in it. */
export function lessonsPicked(file: LessonsFile | null, role: string, brief: string, capChars: number): { text: string; ids: string[] } {
  let out = isSharedRole(role) ? SHARED_LABEL : LABEL;
  const ids: string[] = [];
  for (const l of pickLessons(file, role, brief)) {
    const line = `\n- ${l.text}`;
    if (out.length + line.length > capChars) break;
    out += line;
    ids.push(l.id);
  }
  return ids.length ? { text: out, ids } : { text: "", ids };
}

/** A shared role's active lessons that share any word with the brief (given or not): they never drop out as unmatched. */
export const matchedIds = (file: LessonsFile | null, role: string, brief: string): string[] =>
  (file?.items ?? []).filter((l) => l.role === role && !l.droppedAt && relevance(l.text, brief) > 0).map((l) => l.id);

/** The text of `lessonsPicked`. */
export const lessonsBlock = (file: LessonsFile | null, role: string, brief: string, capChars: number): string => lessonsPicked(file, role, brief, capChars).text;
