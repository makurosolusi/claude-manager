import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { compareRuns, renderComparison, type Comparison } from "../eval/eval.compare.ts";
import { ESTIMATE_CONFIRM_USD, estimateRun, MIN_ESTIMATE_TRIALS, renderEstimate } from "../eval/eval.estimate.ts";
import { DEFAULT_MODEL, runEval } from "../eval/eval.run.ts";
import { findRun, listRuns } from "../eval/eval.store.ts";
import { loadSuite } from "../eval/eval.newcomer.tasks.ts";
import { DEFAULT_EVALS_DIR, selectTasks } from "../eval/eval.tasks.ts";
import type { RunSummary } from "../eval/eval.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager eval <subcommand>

  eval run [--suite <name>] [--no-features-block] [--quick] [--role <r>] [--task <id>] [--trials <n>] [--concurrency <n>] [--label <label>] [--model <m>] [--aa-of <id>] [--yes] [--estimate] [--dir ./evals]
                                  Run the eval tasks (--task takes a comma list of ids) against this branch's role prompts and save the results
  eval list [--suite <name>] [--dir ./evals]
                                  The tasks, then the saved runs
                                  --suite <name> (only "newcomer"): on demand only; a manager that knows nothing of this machine gets the owner's
                                  words and must name the right claude-manager command (checked in its final text, no tools run).
                                  The prompt starts with the session-start features block; --no-features-block drops it (prompt-only baseline)
  eval compare <id> <id>          Median change of run b against run a, paired by task

Each trial copies the sandbox to a temp folder, runs the role with claude, runs the task's checker and measures
success, work tokens, wall time, turns, full test-suite runs and polls. Runs use --concurrency 4 by default (trials are
independent); wall time is only compared between runs at concurrency 1.
--quick is the routine check: one trial of the one most telling task per role. It is indicative only and is only
compared with another quick run. For a number you rely on, run the full set with --trials 3 or more, and a repeat of an
unchanged run with --aa-of <id> to get the noise floor shown in compare.
A run of 2+ trials prints its estimate (tokens, cost and time from past runs) first; any run needs
--yes when its estimate passes $${ESTIMATE_CONFIRM_USD}; --estimate prints it and stops. While running it prints
[expect] <seconds>s once and [progress] <done>/<total> eta <seconds>s <task>#<trial> after each trial.
Runs call the real model and cost money. Results are in ~/.claude-manager/evals/<run>/ (trials.jsonl, summary.json, reports/).

Examples:
  claude-manager eval run --quick --label routine
  claude-manager eval run --trials 3 --label base --estimate
  claude-manager eval run --role coder --trials 3 --label base --yes
  claude-manager eval run --trials 3 --label base-again --aa-of base --yes
  claude-manager eval list
  claude-manager eval compare base prompts-v2`;

const OPTIONS = {
  role: { type: "string" }, task: { type: "string" }, trials: { type: "string" }, concurrency: { type: "string", default: "4" },
  label: { type: "string", default: "" }, model: { type: "string", default: DEFAULT_MODEL }, "aa-of": { type: "string" }, dir: { type: "string", default: DEFAULT_EVALS_DIR },
  suite: { type: "string" }, "no-features-block": { type: "boolean", default: false }, quick: { type: "boolean", default: false }, yes: { type: "boolean", default: false }, estimate: { type: "boolean", default: false },
} as const;

function count(name: string, v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw usageError("eval run", `--${name} needs a whole number of 1 or more`, USAGE);
  return n;
}

const rate = (s: RunSummary) => `${s.tasks.reduce((a, t) => a + t.passes, 0)}/${s.tasks.reduce((a, t) => a + t.trials, 0)}`;

async function run(values: ReturnType<typeof parse>["values"]): Promise<number> {
  if (values.quick && values.trials && values.trials !== "1") throw usageError("eval run", "--quick runs 1 trial per task", USAGE);
  const trials = values.quick ? 1 : count("trials", values.trials ?? "3");
  const concurrency = count("concurrency", values.concurrency);
  const tasks = selectTasks(loadSuite(values.dir, values.suite, !values["no-features-block"]), { role: values.role, task: values.task, quick: values.quick });
  const est = estimateRun(tasks, trials, concurrency);
  if (values.estimate || trials >= MIN_ESTIMATE_TRIALS) console.log(renderEstimate(est));
  if (values.estimate) return 0;
  if (est.costUsd > ESTIMATE_CONFIRM_USD && !values.yes) {
    throw new CliError(`eval run: the estimate is over $${ESTIMATE_CONFIRM_USD}; rerun with --yes to go ahead, or use --quick or fewer trials.`);
  }
  const aaOf = values["aa-of"] ? findRun(values["aa-of"]).runId : undefined;
  console.log(`[expect] ${est.wallS}s`);
  // Ctrl-C kills the running claudes (their own process groups) and lets each trial delete its temp dir.
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const s = await runEval({
    dir: values.dir, suite: values.suite, featuresBlock: !values["no-features-block"], role: values.role, task: values.task, trials, concurrency, quick: values.quick, label: values.label, model: values.model, aaOf, signal: stop.signal,
    onTrial: (r) => console.log(`${r.task} #${r.trial} ${r.pass ? "pass" : "FAIL"} ${r.workTokens} tokens ${(r.wallMs / 1000).toFixed(0)}s ${r.reasons.join("; ").slice(0, 80)}`),
    onProgress: (p) => console.log(`[progress] ${p.done}/${p.total} eta ${p.etaS}s ${p.task}#${p.trial}`),
  }).finally(() => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  });
  console.log(`run ${s.runId}: ${rate(s)} passed, ${s.cli}, model ${s.model}${s.quick ? " (quick: indicative only, compare with quick runs only)" : s.smoke ? " (smoke: 1 trial per task, cannot be compared)" : ""}`);
  return 0;
}

function list(dir: string, suite?: string): number {
  const tasks = loadSuite(dir, suite);
  console.log([...tasks.map((t) => `${t.id.padEnd(8)} ${t.role.padEnd(12)} ${t.title.slice(0, 70)}`), "", ...listRuns().map((r) => `${r.runId}  ${rate(r)} passed  ${r.trials} trial(s)${r.quick ? " quick" : r.smoke ? " smoke" : ""}${r.aaOf ? ` A/A of ${r.aaOf}` : ""}  ${r.cli}  ${r.model}`)].join("\n").trimEnd());
  return 0;
}

/** The A/A pair that sets the noise floor: this run repeated another one, or another run repeated it. */
function noiseFor(a: RunSummary, b: RunSummary): Comparison | undefined {
  const runs = listRuns();
  for (const r of [a, b]) {
    const twin = runs.find((x) => x.aaOf === r.runId) ?? (r.aaOf ? runs.find((x) => x.runId === r.aaOf) : undefined);
    if (twin && !twin.smoke && !r.smoke && !r.quick) return compareRuns(r.aaOf ? twin : r, r.aaOf ? r : twin);
  }
  return undefined;
}

function compare(a: string, b: string): number {
  const ra = findRun(a);
  const rb = findRun(b);
  console.log(renderComparison(compareRuns(ra, rb), noiseFor(ra, rb)));
  return 0;
}

const parse = (args: string[]) => parseArgs({ args, options: OPTIONS, allowPositionals: true });

export const evalCommand: Command = {
  name: "eval",
  summary: "Measure the role prompts on a fixed task set",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args;
    if (!sub || sub === "help" || sub === "--help") return console.log(USAGE), 0;
    const { values, positionals } = parse(rest);
    if (sub === "run") {
      if (positionals.length) throw usageError("eval run", `unexpected argument "${positionals[0]}"`, USAGE);
      return run(values);
    }
    if (sub === "list") return list(values.dir, values.suite);
    if (sub === "compare") {
      if (positionals.length !== 2) throw usageError("eval compare", "expected two runs", USAGE);
      return compare(positionals[0]!, positionals[1]!);
    }
    throw usageError("eval", `unknown subcommand "${sub}"`, USAGE);
  },
};
