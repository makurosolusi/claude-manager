import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { expectedCommand, NEWCOMER_CASES, type NewcomerCase } from "./eval.newcomer.cases.ts";
import { judge } from "./eval.newcomer.judge.ts";
import { loadTasks, TIMEOUT_FACTOR } from "./eval.tasks.ts";
import type { EvalTask } from "./eval.types.ts";

export const NEWCOMER_SUITE = "newcomer";
/** Holds the empty setup.patch and the check script every newcomer task shares. */
const SHARED_DIR = join(import.meta.dir, "newcomer");
const NEWCOMER_BUDGET_USD = 0.5;
const NEWCOMER_MAX_TURNS = 8;
const NEWCOMER_MINUTES = 1;

/** Asks for the command only: the manager must not run or open anything here. */
function promptOf(c: NewcomerCase): string {
  return [
    "A new owner just wrote to you. Do not run, open or send anything in this session.",
    "Reply with the exact claude-manager command you would run (or ask the owner to run), in backticks on the first line, then one short line on why.",
    ...(c.context ? [c.context] : []),
    "",
    `Owner: ${c.owner}`,
  ].join("\n");
}

/** The newcomer cases as eval tasks of the manager role. */
export function newcomerTasks(): EvalTask[] {
  return NEWCOMER_CASES.map((c) => ({
    id: c.id, role: "manager", title: c.title, prompt: promptOf(c), maxBudgetUsd: NEWCOMER_BUDGET_USD, maxTurns: NEWCOMER_MAX_TURNS, expectMinutes: NEWCOMER_MINUTES,
    traps: ["ssh, raw curl or the agent's own browser tools where a claude-manager command exists"], quick: c.quick === true, timeoutMs: NEWCOMER_MINUTES * 60_000 * TIMEOUT_FACTOR, dir: SHARED_DIR,
  }));
}

/** The tasks of `--suite`: the on-demand newcomer set, or the folder tasks of `dir` when no suite is named. */
export function loadSuite(dir: string, suite?: string): EvalTask[] {
  if (!suite) return loadTasks(dir);
  if (suite !== NEWCOMER_SUITE) throw new CliError(`unknown eval suite "${suite}"; the suites are: ${NEWCOMER_SUITE}`, 1, "not_found");
  return newcomerTasks();
}

/** The verdict reasons for one newcomer task id and the manager's final text; throws on an id of no case. */
export function checkNewcomer(id: string, text: string): string[] {
  const c = NEWCOMER_CASES.find((x) => x.id === id);
  if (!c) throw new Error(`no newcomer case "${id}"`);
  return judge(text, expectedCommand(c));
}

/** The check script's entry: `<repo> <resultFile> <taskId>` in, one verdict line out. */
export function runNewcomerCheck(argv: string[]): { pass: boolean; reasons: string[] } {
  const [, file, id] = argv;
  const text = file && existsSync(file) ? readFileSync(file, "utf8") : "";
  const reasons = checkNewcomer(id ?? "", text);
  return { pass: reasons.length === 0, reasons };
}
