import { parseArgs } from "node:util";
import { compareRuns, renderComparison, type Comparison } from "../eval/eval.compare.ts";
import { DEFAULT_MODEL, runEval } from "../eval/eval.run.ts";
import { findRun, listRuns } from "../eval/eval.store.ts";
import { DEFAULT_EVALS_DIR, loadTasks } from "../eval/eval.tasks.ts";
import type { RunSummary } from "../eval/eval.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager eval <subcommand>

  eval run [--role <r>] [--task <id>] [--trials <n>] [--concurrency <n>] [--label <label>] [--model <m>] [--aa-of <id>] [--dir ./evals]
                                  Run the eval tasks (--task takes a comma list of ids) against this branch's role prompts and save the results
  eval list [--dir ./evals]       The tasks, then the saved runs
  eval compare <id> <id>          Median change of run b against run a, paired by task

Each trial copies the sandbox to a temp folder, runs the role with claude, runs the task's checker and measures
success, work tokens, wall time, turns, full test-suite runs and polls. One trial per task is a smoke run: it is
saved but never compared. Use --trials 3 or more, and --concurrency 1 (the default) for wall time. Mark a repeat of
an unchanged run with --aa-of <id> to get the noise floor shown in compare. Runs call the real model and cost money.
Results are in ~/.claude-manager/evals/<run>/ (trials.jsonl, summary.json).

Examples:
  claude-manager eval run --role coder --trials 3 --label base
  claude-manager eval run --trials 3 --label base-again --aa-of base
  claude-manager eval list
  claude-manager eval compare base prompts-v2`;

const OPTIONS = {
  role: { type: "string" }, task: { type: "string" }, trials: { type: "string", default: "3" }, concurrency: { type: "string", default: "1" },
  label: { type: "string", default: "" }, model: { type: "string", default: DEFAULT_MODEL }, "aa-of": { type: "string" }, dir: { type: "string", default: DEFAULT_EVALS_DIR },
} as const;

function count(name: string, v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw usageError("eval run", `--${name} needs a whole number of 1 or more`, USAGE);
  return n;
}

const rate = (s: RunSummary) => `${s.tasks.reduce((a, t) => a + t.passes, 0)}/${s.tasks.reduce((a, t) => a + t.trials, 0)}`;

async function run(values: ReturnType<typeof parse>["values"]): Promise<number> {
  const aaOf = values["aa-of"] ? findRun(values["aa-of"]).runId : undefined;
  // Ctrl-C kills the running claudes (their own process groups) and lets each trial delete its temp dir.
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const s = await runEval({
    dir: values.dir, role: values.role, task: values.task, trials: count("trials", values.trials), concurrency: count("concurrency", values.concurrency),
    label: values.label, model: values.model, aaOf, signal: stop.signal,
    onTrial: (r) => console.log(`${r.task} #${r.trial} ${r.pass ? "pass" : "FAIL"} ${r.workTokens} tokens ${(r.wallMs / 1000).toFixed(0)}s ${r.reasons.join('; ').slice(0, 80)}`),
  }).finally(() => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  });
  console.log(`run ${s.runId}: ${rate(s)} passed, ${s.cli}, model ${s.model}${s.smoke ? " (smoke: 1 trial per task, cannot be compared)" : ""}`);
  return 0;
}

function list(dir: string): number {
  const tasks = loadTasks(dir);
  console.log([...tasks.map((t) => `${t.id.padEnd(8)} ${t.role.padEnd(12)} ${t.title.slice(0, 70)}`), "", ...listRuns().map((r) => `${r.runId}  ${rate(r)} passed  ${r.trials} trial(s)${r.smoke ? " smoke" : ""}${r.aaOf ? ` A/A of ${r.aaOf}` : ""}  ${r.cli}  ${r.model}`)].join("\n").trimEnd());
  return 0;
}

/** The A/A pair that sets the noise floor: this run repeated another one, or another run repeated it. */
function noiseFor(a: RunSummary, b: RunSummary): Comparison | undefined {
  const runs = listRuns();
  for (const r of [a, b]) {
    const twin = runs.find((x) => x.aaOf === r.runId) ?? (r.aaOf ? runs.find((x) => x.runId === r.aaOf) : undefined);
    if (twin && !twin.smoke && !r.smoke) return compareRuns(r.aaOf ? twin : r, r.aaOf ? r : twin);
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
    if (sub === "list") return list(values.dir);
    if (sub === "compare") {
      if (positionals.length !== 2) throw usageError("eval compare", "expected two runs", USAGE);
      return compare(positionals[0]!, positionals[1]!);
    }
    throw usageError("eval", `unknown subcommand "${sub}"`, USAGE);
  },
};
