/** One task of the eval set: `<evals>/tasks/<id>/task.json` plus its setup.patch, solution.patch and check.ts. */
export interface EvalTask {
  id: string;
  role: string;
  /** Sent to the role on stdin. */
  prompt: string;
  /** `--max-budget-usd` for one trial. */
  budgetUsd: number;
  maxTurns: number;
  timeoutMs: number;
  /** Absolute path of the task folder. */
  dir: string;
}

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
}

/** One line of trials.jsonl. */
export interface TrialRow extends Omit<TrialMetrics, "resultText"> {
  runId: string;
  task: string;
  role: string;
  trial: number;
  pass: boolean;
  /** Last line the checker printed, or why the trial did not finish. */
  note: string;
}

export interface TaskSummary {
  task: string;
  role: string;
  trials: number;
  passes: number;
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
  /** The run id this run repeats unchanged (an A/A pair that sets the noise floor). */
  aaOf?: string;
  tasks: TaskSummary[];
}
