import type { Finding, WatchState } from "./watchdog.detect.ts";
import { SEEN_MAX } from "./watchdog.rules.ts";
import type { TraceEvent } from "./worker.trace.ts";

// Loop discipline (roles order R3): a worker that makes LOOP_STEPS tool calls without progress, or fails the same
// command with the same signature LOOP_SAME_FAIL times, must stop and re-plan. Progress (a new command, path or query, an
// edit, a failure that changed) is counted by `observe`; this file owns the failure signatures and the verdict per tick.
// Loop 1 and 2 are one-shot denies (the ladder never drains for them); loop 3 is a clear finding, so the ladder drains.

/**
 * Tool calls without progress that make a loop. Measured on this project's 49 newest worker transcripts (43 ended
 * STATUS: DONE): steps-without-progress p95 = 2, max = 2; no worker had the same failure 3 times; loop 1 would fire on
 * 0 of 49 at N=12 (plan target: at most 10%). The p95 itself is too tight to be a limit (it would fire on any real
 * stall), so N stays at 12, six times the busiest worker seen. Re-measure when the corpus grows.
 */
export const LOOP_STEPS = 12;
/** The same command failing with the same signature this many times is a loop. */
export const LOOP_SAME_FAIL = 3;
/** The loop at which the watchdog stops waiting and drains (1 and 2 are one-shot re-plan denies, 2 also alerts). */
export const LOOP_DRAIN_AT = 3;
const SIG_MAX = 200;

/** A failure as compared between runs: the first lines of the output, digits and whitespace collapsed (times, counts, pids). */
const signature = (text: string): string => text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, SIG_MAX);

/**
 * Records a result of Bash command `key`. True when the command failed again with a different signature than its last
 * failure (progress); a success forgets the command; the same signature counts up.
 */
export function failureChanged(s: WatchState, key: string, e: Extract<TraceEvent, { kind: "result" }>): boolean {
  if (!e.isError && e.exit === 0) {
    s.fails.delete(key);
    return false;
  }
  const sig = signature(e.text);
  const prev = s.fails.get(key);
  s.fails.delete(key); // re-inserted last, so the oldest is dropped first
  s.fails.set(key, prev && prev.sig === sig ? { sig, n: prev.n + 1 } : { sig, n: 1 });
  if (s.fails.size > SEEN_MAX) s.fails.delete(s.fails.keys().next().value!);
  return prev !== undefined && prev.sig !== sig;
}

/** The loop findings of this tick; a loop counts once, then its step and failure counters start over. */
export function loopFindings(s: WatchState): Finding[] {
  const repeated = Math.max(0, ...[...s.fails.values()].map((f) => f.n));
  if (s.steps >= LOOP_STEPS || repeated >= LOOP_SAME_FAIL) {
    s.loops++;
    s.steps = 0;
    s.fails.clear();
    const why = repeated >= LOOP_SAME_FAIL ? `the same command failed ${repeated} times` : `${LOOP_STEPS} steps with nothing new`;
    const level = Math.min(s.loops, LOOP_DRAIN_AT);
    return [{ kind: "loop", clear: level >= LOOP_DRAIN_AT, ...(level < LOOP_DRAIN_AT ? { replan: level as 1 | 2 } : {}), detail: `loop ${s.loops}: ${why}`, suggest: "it must write a new PLAN/EXPECT and change approach; or TaskStop and split the brief" }];
  }
  return s.loops >= LOOP_DRAIN_AT ? [{ kind: "loop", clear: true, detail: `loop ${s.loops}: still looping`, suggest: "TaskStop it; relaunch with a sharper brief" }] : [];
}
