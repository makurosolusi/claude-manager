// Shapes of the per-role, per-project lessons memory (`<appDir>/lessons/<projectKey>.json`). Types and constants only.

/** `claim` = a report contradicted by the transcript or a failing manager check; `loop` and `watch` = watchdog episodes. */
export type LessonKind = "claim" | "loop" | "watch" | "owner";

export interface Lesson {
  id: string;
  /** The role it is for, or `*` for every role. */
  role: string;
  kind: LessonKind;
  /** Template text (never a command or report text), at most LESSON_TEXT_MAX characters, masked. */
  text: string;
  /** Same role + kind + subject = the same lesson (hits add up). */
  dedupe: string;
  /** Distinct reports that showed it; a learned lesson needs LESSON_MIN_HITS. */
  hits: number;
  firstAt: string;
  lastAt: string;
  /** What proved it (track line report ids, or `owner`); a source seen twice counts once. */
  src: { type: "track" | "episode" | "owner"; ref: string }[];
  /** Spawns that got it (folded from spawn.jsonl), and when it was first injected. */
  injected: number;
  injectedAt?: string;
  /** Hits seen after `injectedAt`: the mistake came back although the lesson was given. */
  hitsAfter?: number;
  pinned?: true;
}

export interface LessonsFile {
  v: 1;
  items: Lesson[];
  /** Newest track line and spawn log line times (ms) already folded in. */
  cursor: { track: number; spawn?: number };
}

export const LESSON_TEXT_MAX = 200;
export const LESSON_MIN_HITS = 2;
/** A learned lesson expires this long after it was last seen; owner lessons do not. */
export const LESSON_TTL_MS = 45 * 24 * 3600_000;
export const LESSONS_PER_ROLE = 20;
/** Most lessons injected on one spawn, and the lowest score that gets one in. */
export const INJECT_TOP = 3;
export const INJECT_MIN_SCORE = 1;
