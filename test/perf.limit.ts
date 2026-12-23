// Speed assertions that survive a busy machine: measure again instead of raising the limit.

/** Shared GitHub runners are slower than the owner's machine; small enough that a doubled time still fails. */
export const CI_SPEED_TOLERANCE = 1.5;
/** A stall slows one round; a real regression slows all of them. */
export const SPEED_ROUNDS = 3;

export const speedLimit = (ms: number, env: Record<string, string | undefined> = process.env) =>
  env.GITHUB_ACTIONS === "true" ? ms * CI_SPEED_TOLERANCE : ms;

/** The best of up to SPEED_ROUNDS measurements; stops at the first one within `limit`. */
export async function bestOfRounds(limit: number, measure: () => number | Promise<number>): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < SPEED_ROUNDS && best > limit; i++) best = Math.min(best, await measure());
  return best;
}

/** Nearest rank. */
export const percentile = (times: readonly number[], q: number) => [...times].sort((a, b) => a - b)[Math.max(Math.ceil(times.length * q), 1) - 1]!;

/** Milliseconds `fn` takes. */
export async function timed(fn: () => unknown): Promise<number> {
  const t = performance.now();
  await fn();
  return performance.now() - t;
}

/** One round of `runs` calls; logs p50 and p95 and returns the asked percentile. */
export async function timedRound(label: string, runs: number, q: number, call: () => unknown): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) times.push(await timed(call));
  console.log(`${label}: p50=${percentile(times, 0.5).toFixed(1)}ms p95=${percentile(times, 0.95).toFixed(1)}ms over ${runs} runs`);
  return percentile(times, q);
}
