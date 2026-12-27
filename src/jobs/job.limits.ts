import type { JobCaps } from "./job.types.ts";

// Host-enforced safety caps (D8, D9): defaults an owner may raise per job, up to the ceilings. Never prompt text.
export const DEFAULT_CAPS: JobCaps = { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 };
// usdPerDay ceiling: the plan says "owner budget"; a fixed named ceiling until a job can read the budget config.
export const CAP_CEILINGS: JobCaps = { maxRuns: 500, maxRuntimeMin: 240, usdPerDay: 100, failPause: 10 };
/** An ask job's defaults; `maxRuntimeMin` is the light run's, one that needs a project or the app's data gets the long one. */
export const ASK_CAPS: JobCaps = { ...DEFAULT_CAPS, maxRuntimeMin: 10, failPause: 3 };
export const ASK_LONG_RUNTIME_MIN = 30;
/** An ask job missed by at most this (computer off) still runs once. */
export const ASK_CATCH_UP_MS = 12 * 60 * 60_000;
export const ASK_MORE_TIMES_MAX = 5;
export const TITLE_MIN = 3;
export const TITLE_MAX = 60;
export const ANSWER_MAX = 4000;
export const ANSWERS_KEPT = 30;
export const DEFAULT_EXPIRY_DAYS = 7;
export const MAX_EXPIRY_DAYS = 90;
export const MIN_EVERY_MIN = 15;
export const MIN_GAP_MIN = 1;
export const BRIEF_MAX = 2000;
export const RESULT_MAX = 500;
export const CHECK_CMD_MAX = 500;
/** Running job runs at once, across projects, by default. */
export const DEFAULT_CONCURRENT_RUNS = 2;
/** Live (active or paused) jobs one manager may have: its jobs start without the owner's OK, so their number is capped too. */
export const MAX_JOBS_PER_MANAGER = 10;
export const DAY_MS = 86_400_000;
