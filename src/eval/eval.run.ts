import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { defaultRun, ONESHOT_ENV, type OneshotRun } from "../claude/claude.oneshot.ts";
import { BRAIN_RUN_ENV } from "../claude/run.env.ts";
import { spawnEnv } from "../claude/connections.spawn.ts";
import { parseStream, summarizeRows } from "./eval.metrics.ts";
import { prepareTrial } from "./eval.sandbox.ts";
import { appendTrial, newRunId, startRun, writeReport, writeSummary } from "./eval.store.ts";
import { etaSeconds } from "./eval.estimate.ts";
import { loadSuite } from "./eval.newcomer.tasks.ts";
import { selectTasks } from "./eval.tasks.ts";
import { MIN_COMPARE_TRIALS, type EvalTask, type RunSummary, type TrialRow } from "./eval.types.ts";

export const DEFAULT_MODEL = "sonnet";
const VERSION_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 300_000;

export interface EvalRunOptions {
  dir: string;
  role?: string;
  task?: string;
  trials: number;
  concurrency: number;
  label: string;
  model: string;
  aaOf?: string;
  /** One task per role (`--quick`). */
  quick?: boolean;
  /** A named on-demand task set (`--suite newcomer`) instead of the task folders of `dir`. */
  suite?: string;
  /** False (`--no-features-block`): the newcomer suite runs without the session-start features block, the prompt-only baseline. */
  featuresBlock?: boolean;
  /** Test seams: the claude binary, the process runner and the child env. */
  claudeBin?: string;
  run?: OneshotRun;
  env?: Record<string, string | undefined>;
  onTrial?: (row: TrialRow) => void;
  /** After each finished trial: trials done, trials in all, ETA in seconds. */
  onProgress?: (p: { done: number; total: number; etaS: number; task: string; trial: number }) => void;
  /** Aborted (Ctrl-C): running claudes are killed, no new trial starts. */
  signal?: AbortSignal;
}

/** The argv after the binary for one trial (the S0 working command; never a bypass mode). */
export function trialArgs(task: EvalTask, o: { model: string; settingsFile: string; agentsFile: string }): string[] {
  return [
    "-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--model", o.model,
    "--permission-mode", "acceptEdits", "--settings", o.settingsFile, "--setting-sources", "project",
    "--agents", o.agentsFile, "--agent", task.role, "--disallowedTools", "WebSearch,WebFetch",
    "--max-turns", String(task.maxTurns), "--max-budget-usd", String(task.maxBudgetUsd),
  ];
}

function childEnv(base: Record<string, string | undefined>, tmp?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(spawnEnv(base))) if (v !== undefined) env[k] = v;
  env[ONESHOT_ENV] = "1"; // no claude-manager hook acts in an eval run
  env[BRAIN_RUN_ENV] = "1";
  if (tmp) env.TMPDIR = tmp;
  return env;
}

/** The checker prints one JSON line {pass, reasons[]}; with no such line the failure is its exit code and stderr. */
export function checkReasons(c: { code: number | null; stdout: string; stderr: string }): string[] {
  for (const line of c.stdout.trim().split("\n").reverse()) {
    try {
      const v = JSON.parse(line) as { pass?: boolean; reasons?: unknown };
      if (typeof v.pass === "boolean") return Array.isArray(v.reasons) ? v.reasons.map(String) : [];
    } catch {
      continue; // not the verdict line
    }
  }
  return c.code === 0 ? [] : [`checker exited ${c.code} without a verdict: ${c.stderr.trim().slice(0, 200)}`];
}

/** One trial: sandbox copy, claude, checker, metrics; the temp dir is always deleted. */
async function trialBody(o: EvalRunOptions, runId: string, task: EvalTask, trial: number): Promise<TrialRow> {
  const bin = o.claudeBin ?? resolveClaudeBin().path;
  const run = o.run ?? defaultRun;
  const t = await prepareTrial(o.dir, task);
  const env = childEnv(o.env ?? process.env, t.tmp);
  try {
    const t0 = Date.now();
    let note = "";
    let metrics = parseStream("");
    try {
      const res = await run([bin, ...trialArgs(task, { model: o.model, settingsFile: t.settingsFile, agentsFile: t.agentsFile })], { cwd: t.repo, env, stdin: task.prompt, timeoutMs: task.timeoutMs, signal: o.signal });
      metrics = parseStream(res.stdout);
      if (res.code !== 0 && !metrics.resultText) note = `claude exited ${res.code}: ${res.stderr.trim().slice(0, 200)}`;
    } catch (err) {
      note = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
    metrics.wallMs = Date.now() - t0;
    writeFileSync(t.resultFile, metrics.resultText);
    writeReport(runId, task.id, trial, metrics.resultText);
    const check = await run([Bun.which("bun") ?? "bun", join(task.dir, "check.ts"), t.repo, t.resultFile, task.id], { cwd: t.repo, env: { ...(process.env as Record<string, string>), TMPDIR: t.tmp }, stdin: "", timeoutMs: CHECK_TIMEOUT_MS, signal: o.signal }).catch((err: Error) => ({ code: 1, stdout: "", stderr: err.message }));
    const { resultText: _result, ...rest } = metrics;
    const reasons = note ? [note] : checkReasons(check);
    return { ...rest, runId, task: task.id, role: task.role, trial, pass: check.code === 0 && !note, ran: !note, reasons };
  } finally {
    rmSync(t.root, { recursive: true, force: true });
  }
}

/** A trial the harness could not run (broken sandbox, bad patch, missing claude) is a failed row, so the run goes on. */
export async function runTrial(o: EvalRunOptions, runId: string, task: EvalTask, trial: number): Promise<TrialRow> {
  try {
    return await trialBody(o, runId, task, trial);
  } catch (err) {
    const { resultText: _result, ...zero } = parseStream("");
    return { ...zero, runId, task: task.id, role: task.role, trial, pass: false, ran: false, reasons: [`harness: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300)] };
  }
}

/** Runs the selected tasks `trials` times each, `concurrency` at a time; saves trials.jsonl and summary.json. */
export async function runEval(o: EvalRunOptions): Promise<RunSummary> {
  const tasks = selectTasks(loadSuite(o.dir, o.suite, o.featuresBlock), o);
  const runId = newRunId(o.label);
  startRun(runId);
  const bin = o.claudeBin ?? resolveClaudeBin().path;
  const ver = await (o.run ?? defaultRun)([bin, "--version"], { cwd: process.cwd(), env: childEnv(o.env ?? process.env), stdin: "", timeoutMs: VERSION_TIMEOUT_MS }).catch(() => ({ stdout: "unknown" }));
  const jobs = Array.from({ length: o.trials }, (_, i) => tasks.map((t) => ({ t, trial: i + 1 }))).flat();
  const rows: TrialRow[] = [];
  let next = 0;
  const worker = async () => {
    for (let j = next++; j < jobs.length && !o.signal?.aborted; j = next++) {
      const row = await runTrial(o, runId, jobs[j]!.t, jobs[j]!.trial);
      if (o.signal?.aborted) break; // a cancelled trial is not a measurement
      rows.push(row);
      appendTrial(row);
      o.onTrial?.(row);
      o.onProgress?.({ done: rows.length, total: jobs.length, etaS: etaSeconds(rows.map((x) => x.wallMs), jobs.length - rows.length, o.concurrency), task: row.task, trial: row.trial });
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, o.concurrency), jobs.length) }, worker));
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  rows.sort((a, b) => order.get(a.task)! - order.get(b.task)! || a.trial - b.trial);
  const summary: RunSummary = {
    runId, label: o.label, at: new Date().toISOString(), cli: ver.stdout.trim().split("\n")[0] || "unknown", model: o.model, trials: o.trials,
    concurrency: o.concurrency, smoke: o.trials < MIN_COMPARE_TRIALS, ...(o.quick ? { quick: true as const } : {}), ...(o.aaOf ? { aaOf: o.aaOf } : {}), tasks: summarizeRows(rows),
  };
  writeSummary(summary);
  return summary;
}
