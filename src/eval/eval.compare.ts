import { CliError } from "../cli.error.ts";
import type { RunSummary, TaskSummary } from "./eval.types.ts";

const METRICS = ["workTokens", "costUsd", "wallMs", "turns", "fullSuiteRuns", "polls"] as const;
type Metric = (typeof METRICS)[number];

export interface TaskDelta {
  task: string;
  passA: number;
  passB: number;
  /** Relative change of the median, B against A; null when A's median is 0 or the metric is not comparable. */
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
}

const rel = (a: number, b: number): number | null => (a === 0 ? null : (b - a) / a);
const med = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1]! : (s[(s.length >> 1) - 1]! + s[s.length >> 1]!) / 2;
};

/** Paired by task, medians against medians. Refuses when either run is a smoke run (one trial). */
export function compareRuns(a: RunSummary, b: RunSummary): Comparison {
  if (a.smoke || b.smoke) {
    const which = [a.smoke ? a.runId : "", b.smoke ? b.runId : ""].filter(Boolean).join(", ");
    throw new CliError(`eval compare: ${which} ran 1 trial per task (a smoke run); a delta from one trial is noise. Rerun with --trials 3 or more.`);
  }
  const wallComparable = a.concurrency === 1 && b.concurrency === 1;
  const bBy = new Map(b.tasks.map((t) => [t.task, t]));
  const pairs = a.tasks.flatMap((ta) => (bBy.has(ta.task) ? [[ta, bBy.get(ta.task)!] as [TaskSummary, TaskSummary]] : []));
  if (!pairs.length) throw new CliError(`eval compare: ${a.runId} and ${b.runId} share no task`);
  const tasks = pairs.map(([ta, tb]) => ({
    task: ta.task, passA: ta.passRate, passB: tb.passRate,
    delta: Object.fromEntries(METRICS.map((m) => [m, m === "wallMs" && !wallComparable ? null : rel(ta.median[m], tb.median[m])])) as Record<Metric, number | null>,
  }));
  const overall = Object.fromEntries(METRICS.map((m) => [m, med(tasks.flatMap((t) => (t.delta[m] === null ? [] : [t.delta[m]!])))])) as Record<Metric, number | null>;
  return { a: a.runId, b: b.runId, tasks, wallComparable, overall };
}

const pct = (d: number | null) => (d === null ? "n/a" : `${d >= 0 ? "+" : ""}${(d * 100).toFixed(0)}%`);
const line = (name: string, d: Record<Metric, number | null>) => `${name.padEnd(10)} ${METRICS.map((m) => pct(d[m]).padStart(8)).join(" ")}`;

/** The table, plus the noise floor (the deltas of an A/A pair of this run) when one is marked. */
export function renderComparison(c: Comparison, noise?: Comparison): string {
  const head = `${"task".padEnd(10)} ${METRICS.map((m) => m.slice(0, 8).padStart(8)).join(" ")}   pass A -> B`;
  const rows = c.tasks.map((t) => `${line(t.task, t.delta)}   ${t.passA.toFixed(2)} -> ${t.passB.toFixed(2)}`);
  const out = [`${c.a} -> ${c.b} (median change, paired by task)`, head, ...rows, line("overall", c.overall)];
  if (!c.wallComparable) out.push("wallMs n/a: a run used concurrency > 1, so wall time is not comparable");
  if (noise) out.push(`noise floor (A/A pair ${noise.a} vs ${noise.b}):`, line("overall", noise.overall), "a change inside the noise floor is not a result");
  return out.join("\n");
}
