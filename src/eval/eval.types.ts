/** One task of the eval set: `<evals>/tasks/<id>/task.json` plus its setup.patch, solution.patch and check.ts. */
export interface EvalTask {
  id: string;
  role: string;
  title: string;
  /** Sent to the role on stdin. */
  prompt: string;
  /** `--max-budget-usd` for one trial. */
  maxBudgetUsd: number;
  maxTurns: number;
  /** How long a good run takes; the trial timeout is a multiple of it. */
  expectMinutes: number;
  /** The anti-patterns the task sets (polling, repeated full-suite runs...). */
  traps: string[];
  /** Part of the quick set: the task that tells the most for its role. */
  quick: boolean;
  timeoutMs: number;
  /** Absolute path of the task folder. */
  dir: string;
}

/** Below this many trials per task a run is a smoke run and is never compared. */
export const MIN_COMPARE_TRIALS = 2;

/** What one trial measured; `workTokens` is input + cache creation + output once per message id (no cache reads). */
export interface TrialMetrics {
  workTokens: number;
  costUsd: number | null;
  wallMs: number;
  turns: number;
  /** Bare `bun test` runs (the whole suite, not a named file). */
  fullSuiteRuns: number;
  /** Bash calls that wait (sleep, watch, tail -f). */
  polls: number;
  resultText: string;
  isError: boolean;
  subtype: string;
  /** The worker's PLAN/EXPECT (minutes, tokens), when its first text carried one. */
  declared?: { expectedMin?: number; tokens?: number };
}

/** One line of trials.jsonl. */
export interface TrialRow extends Omit<TrialMetrics, "resultText"> {
  runId: string;
  task: string;
  role: string;
  trial: number;
  pass: boolean;
  /** False when claude never produced a result (timeout, crash, harness error): its metrics are zeros, not measurements. */
  ran: boolean;
  /** Why the checker failed the trial, or why it did not finish; empty on a pass. */
  reasons: string[];
}

export interface TaskSummary {
  task: string;
  role: string;
  trials: number;
  passes: number;
  /** Trials whose metrics are real; the medians use only these. */
  ran: number;
  passRate: number;
  /** Every trial passed. */
  passAll: boolean;
  median: { workTokens: number; costUsd: number; wallMs: number; turns: number; fullSuiteRuns: number; polls: number };
}

export interface RunSummary {
  runId: string;
  label: string;
  at: string;
  cli: string;
  model: string;
  trials: number;
  concurrency: number;
  /** One trial per task: a smoke run, never compared. */
  smoke: boolean;
  /** A quick run (one task per role, one trial): indicative only, compared with quick runs alone. */
  quick?: true;
  /** The run id this run repeats unchanged (an A/A pair that sets the noise floor). */
  aaOf?: string;
  tasks: TaskSummary[];
}
