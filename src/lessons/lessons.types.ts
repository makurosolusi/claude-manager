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
  /** Shared roles only: what the critic got wrong that made this lesson (absent = from the owner or learned). */
  from?: LessonSignal;
  /** Shared roles only: when a brief last matched it, and how often a spawn left it out. */
  matchedAt?: string;
  passed?: number;
  /** Shared roles only: left the active list, and why. Kept so nothing vanishes silently. */
  droppedAt?: string;
  dropped?: "unmatched" | "expired" | "full";
}

export type LessonSignal = "miss" | "false-alarm";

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

/** Roles whose lessons are the owner's taste: one list for every project, without project names. */
export const SHARED_ROLES: readonly string[] = ["critic"];
export const isSharedRole = (role: string): boolean => SHARED_ROLES.includes(role);
/** The shared lessons file. A project key holds only letters, digits and `-` (projectKeyOf), so `_` never collides. */
export const SHARED_KEY = "_shared";
export const SHARED_PER_ROLE = 40;
export const SHARED_INJECT_TOP = 8;
export const SHARED_CAP_CHARS = 1600;
/** A shared lesson this old that no brief ever matched, after this many spawns that got it or left it out, is dropped. */
export const DROP_AGE_MS = 90 * 24 * 3600_000;
export const DROP_MIN_SEEN = 10;
/** Most dropped lessons kept for `lessons list`, newest first. */
export const DROPPED_KEPT = 20;
