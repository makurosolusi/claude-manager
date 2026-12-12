import { median } from "./eval.metrics.ts";
import { listRuns } from "./eval.store.ts";
import type { EvalTask } from "./eval.types.ts";

/** A full run whose estimated cost passes this needs `--yes`. */
export const ESTIMATE_CONFIRM_USD = 3;
/** With no past run of a task: this share of its budget cap is assumed spent per trial. */
const UNKNOWN_BUDGET_SHARE = 0.25;
/** A full run is more than one role and more than one trial per task. */
const MIN_FULL_TRIALS = 2;

export interface Estimate {
  runs: number;
  workTokens: number;
  costUsd: number;
  wallS: number;
  /** Tasks with no past run: their cost is a share of the budget cap and their wall time the declared one. */
  unknown: string[];
}

/** Seconds a run still needs: the median trial time so far, for the trials left, spread over the concurrency. */
export const etaSeconds = (wallsMs: number[], remaining: number, concurrency: number): number =>
  wallsMs.length ? Math.round((median(wallsMs) * Math.ceil(remaining / Math.max(1, concurrency))) / 1000) : 0;

/** Tokens, cost and wall time from the newest past run of each task (its medians) x trials; wall time over the concurrency. */
export function estimateRun(tasks: EvalTask[], trials: number, concurrency: number): Estimate {
  const past = [...listRuns()].reverse();
  const e: Estimate = { runs: tasks.length * trials, workTokens: 0, costUsd: 0, wallS: 0, unknown: [] };
  let wallMs = 0;
  for (const t of tasks) {
    const m = past.flatMap((r) => r.tasks.filter((x) => x.task === t.id && x.ran > 0))[0]?.median;
    if (!m) {
      e.unknown.push(t.id);
      e.costUsd += t.maxBudgetUsd * UNKNOWN_BUDGET_SHARE * trials;
      wallMs += t.expectMinutes * 60_000 * trials;
      continue;
    }
    e.workTokens += m.workTokens * trials;
    e.costUsd += m.costUsd * trials;
    wallMs += m.wallMs * trials;
  }
  e.wallS = Math.round(wallMs / 1000 / Math.max(1, concurrency));
  return e;
}

/** Whether a run is big enough to show an estimate and, past the threshold, to need `--yes`. */
export const isFullRun = (tasks: EvalTask[], trials: number): boolean => trials >= MIN_FULL_TRIALS && new Set(tasks.map((t) => t.role)).size > 1;

export function renderEstimate(e: Estimate): string {
  const note = e.unknown.length ? ` (no past run of ${e.unknown.join(", ")}: a share of the budget cap assumed)` : "";
  return `estimate: ${e.runs} trials, ~${Math.round(e.workTokens / 1000)}k work tokens, ~$${e.costUsd.toFixed(2)}, ~${Math.round(e.wallS / 60)} min${note}`;
}
