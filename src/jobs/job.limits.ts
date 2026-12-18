import type { JobCaps } from "./job.types.ts";

// Host-enforced safety caps (D8, D9): defaults an owner may raise per job, up to the ceilings. Never prompt text.
export const DEFAULT_CAPS: JobCaps = { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 };
// usdPerDay ceiling: the plan says "owner budget"; a fixed named ceiling until a job can read the budget config.
export const CAP_CEILINGS: JobCaps = { maxRuns: 500, maxRuntimeMin: 240, usdPerDay: 100, failPause: 10 };
export const DEFAULT_EXPIRY_DAYS = 7;
export const MAX_EXPIRY_DAYS = 90;
export const MIN_EVERY_MIN = 15;
export const MIN_GAP_MIN = 1;
export const BRIEF_MAX = 2000;
export const RESULT_MAX = 500;
export const CHECK_CMD_MAX = 500;
/** Running job runs at once, across projects: the default and the highest an owner may set. */
export const DEFAULT_CONCURRENT_RUNS = 2;
export const MAX_CONCURRENT_RUNS = 5;
/** Live (active or paused) jobs one manager may have: its jobs start without the owner's OK, so their number is capped too. */
export const MAX_JOBS_PER_MANAGER = 10;
export const DAY_MS = 86_400_000;
