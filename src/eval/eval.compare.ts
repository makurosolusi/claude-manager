import { CliError } from "../cli.error.ts";
import { MIN_COMPARE_TRIALS, type RunSummary, type TaskSummary } from "./eval.types.ts";

const METRICS = ["workTokens", "costUsd", "wallMs", "turns", "fullSuiteRuns", "polls"] as const;
type Metric = (typeof METRICS)[number];
/** Small counts that are often 0 in a baseline: shown as the absolute change, since a percent of 0 says nothing. */
const COUNTS: readonly Metric[] = ["turns", "fullSuiteRuns", "polls"];

export interface TaskDelta {
  task: string;
  passA: number;
  passB: number;
  /** Median change, B against A: relative for sizes, absolute for counts; null when it is not comparable. */
  delta: Record<Metric, number | null>;
}

export interface Comparison {
  a: string;
  b: string;
  tasks: TaskDelta[];
  /** Wall time is only meaningful when both runs ran one trial at a time. */
  wallComparable: boolean;
  /** Median of the per-task deltas, per metric. */
  overall: Record<Metric, number | null>;
  /** Differences that make the numbers less trustworthy (CLI version, task set). */
  warnings: string[];
}

const change = (m: Metric, a: number, b: number): number | null => (COUNTS.includes(m) ? b - a : a === 0 ? null : (b - a) / a);
const med = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1]! : (s[(s.length >> 1) - 1]! + s[s.length >> 1]!) / 2;
};

/** Paired by task, medians against medians. Refuses a smoke run or another model; warns on another CLI or task set. */
export function compareRuns(a: RunSummary, b: RunSummary): Comparison {
  if (Boolean(a.quick) !== Boolean(b.quick)) throw new CliError(`eval compare: ${a.runId} is ${a.quick ? "a quick run" : "a full run"} and ${b.runId} is ${b.quick ? "a quick run" : "a full run"}; quick and full runs are never compared with each other.`);
  if ((a.smoke || b.smoke) && !a.quick) {
    const which = [a.smoke ? a.runId : "", b.smoke ? b.runId : ""].filter(Boolean).join(", ");
    throw new CliError(`eval compare: ${which} ran 1 trial per task (a smoke run); a delta from one trial is noise. Compare runs of at least ${MIN_COMPARE_TRIALS} trials per task (3 is usual).`);
  }
  if (a.model !== b.model) throw new CliError(`eval compare: ${a.runId} used model ${a.model} and ${b.runId} used ${b.model}; a model change is not a prompt change.`);
  const warnings: string[] = a.quick ? ["quick runs (1 trial per task): indicative only, not a result"] : [];
  if (a.cli !== b.cli) warnings.push(`CLI version differs (${a.cli} vs ${b.cli}); a change may come from claude, not the prompts`);
  const wallComparable = a.concurrency === 1 && b.concurrency === 1;
  const bBy = new Map(b.tasks.map((t) => [t.task, t]));
  const pairs = a.tasks.flatMap((ta) => (bBy.has(ta.task) ? [[ta, bBy.get(ta.task)!] as [TaskSummary, TaskSummary]] : []));
  if (!pairs.length) throw new CliError(`eval compare: ${a.runId} and ${b.runId} share no task`);
  if (pairs.length !== a.tasks.length || pairs.length !== b.tasks.length) warnings.push(`task sets differ: only the ${pairs.length} shared task(s) are compared`);
  const tasks = pairs.map(([ta, tb]) => ({
    task: ta.task, passA: ta.passRate, passB: tb.passRate,
    delta: Object.fromEntries(METRICS.map((m) => [m, m === "wallMs" && !wallComparable ? null : change(m, ta.median[m], tb.median[m])])) as Record<Metric, number | null>,
  }));
  const overall = Object.fromEntries(METRICS.map((m) => [m, med(tasks.flatMap((t) => (t.delta[m] === null ? [] : [t.delta[m]!])))])) as Record<Metric, number | null>;
  return { a: a.runId, b: b.runId, tasks, wallComparable, overall, warnings };
}

const fmt = (m: Metric, d: number | null) => (d === null ? "n/a" : `${d >= 0 ? "+" : ""}${COUNTS.includes(m) ? d.toFixed(Number.isInteger(d) ? 0 : 1) : `${(d * 100).toFixed(0)}%`}`);
/** A delta no bigger than the A/A pair's own delta for the same task and metric is noise. */
const quiet = (d: number | null, floor: number | null | undefined) => d !== null && floor !== null && floor !== undefined && Math.abs(d) <= Math.abs(floor);
const line = (name: string, d: Record<Metric, number | null>, floor?: Record<Metric, number | null>) =>
  `${name.padEnd(10)} ${METRICS.map((m) => `${fmt(m, d[m])}${quiet(d[m], floor?.[m]) ? "~" : " "}`.padStart(9)).join("")}`;

/** The table; with an A/A pair of this run, a delta inside its noise floor is marked `~` (within noise). */
export function renderComparison(c: Comparison, noise?: Comparison): string {
  const noiseOf = new Map(noise?.tasks.map((t) => [t.task, t.delta]));
  const head = `${"task".padEnd(10)} ${METRICS.map((m) => m.slice(0, 8).padStart(9)).join("")}   pass A -> B`;
  const rows = c.tasks.map((t) => `${line(t.task, t.delta, noiseOf.get(t.task))}   ${t.passA.toFixed(2)} -> ${t.passB.toFixed(2)}`);
  const out = [`${c.a} -> ${c.b} (median change, paired by task; turns and counts are absolute)`, ...c.warnings.map((w) => `WARNING: ${w}`), head, ...rows, line("overall", c.overall, noise?.overall)];
  if (!c.wallComparable) out.push("wallMs n/a: a run used concurrency > 1, so wall time is not comparable");
  if (noise) out.push(`noise floor (A/A pair ${noise.a} vs ${noise.b}):`, line("overall", noise.overall), "~ = within the noise floor, not a result");
  return out.join("\n");
}
