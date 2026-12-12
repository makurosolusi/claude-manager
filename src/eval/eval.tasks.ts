import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import type { EvalTask } from "./eval.types.ts";

export const DEFAULT_EVALS_DIR = "./evals";
export const DEFAULT_BUDGET_USD = 2;
export const DEFAULT_MAX_TURNS = 40;
export const DEFAULT_EXPECT_MINUTES = 5;
/** A trial may take this many times the expected minutes, up to the cap. */
export const TIMEOUT_FACTOR = 3;
export const MAX_TRIAL_TIMEOUT_MS = 30 * 60_000;
/** In a task prompt: replaced by the text of setup.patch, as a manager would paste a diff into a brief for a role with no git. */
export const SETUP_PATCH_TOKEN = "{{setup.patch}}";
const TASK_FILES = ["task.json", "setup.patch", "check.ts"];

/** The task folders of `<dir>/tasks`, validated, sorted by id. */
export function loadTasks(evalsDir: string): EvalTask[] {
  const root = join(resolve(evalsDir), "tasks");
  if (!existsSync(root)) throw new CliError(`no eval tasks at ${root}; pass --dir <evals folder>`, 1, "not_found");
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().map((id) => loadTask(join(root, id), id));
}

function loadTask(dir: string, id: string): EvalTask {
  for (const f of TASK_FILES) if (!existsSync(join(dir, f))) throw new CliError(`eval task ${id}: ${f} is missing in ${dir}`);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(join(dir, "task.json"), "utf8"));
  } catch (err) {
    throw new CliError(`eval task ${id}: task.json is not valid JSON (${(err as Error).message})`);
  }
  const text = (k: string) => (typeof raw[k] === "string" && raw[k] ? (raw[k] as string) : undefined);
  const num = (k: string, fallback: number) => (typeof raw[k] === "number" && (raw[k] as number) > 0 ? (raw[k] as number) : fallback);
  const role = text("role");
  const rawPrompt = text("prompt") ?? (existsSync(join(dir, "prompt.txt")) ? readFileSync(join(dir, "prompt.txt"), "utf8") : undefined);
  const patch = readFileSync(join(dir, "setup.patch"), "utf8");
  const prompt = rawPrompt?.replaceAll(SETUP_PATCH_TOKEN, () => patch.trimEnd());
  if (!role || !prompt) throw new CliError(`eval task ${id}: task.json needs "role" and "prompt" (or a prompt.txt)`);
  const expectMinutes = num("expectMinutes", DEFAULT_EXPECT_MINUTES);
  const traps = Array.isArray(raw.traps) ? raw.traps.filter((x): x is string => typeof x === "string") : [];
  const timeoutMs = Math.min(expectMinutes * 60_000 * TIMEOUT_FACTOR, MAX_TRIAL_TIMEOUT_MS);
  return { id: text("id") ?? id, role, title: text("title") ?? id, prompt, maxBudgetUsd: num("maxBudgetUsd", DEFAULT_BUDGET_USD), maxTurns: num("maxTurns", DEFAULT_MAX_TURNS), expectMinutes, traps, quick: raw.quick === true, timeoutMs, dir };
}

/** Tasks matching the filters: `task` is a comma list of ids. */
export function selectTasks(all: EvalTask[], f: { role?: string; task?: string; quick?: boolean }): EvalTask[] {
  const ids = f.task?.split(",").map((s) => s.trim()).filter(Boolean);
  let out = all.filter((t) => (!f.role || t.role === f.role) && (!ids || ids.includes(t.id)));
  if (f.quick) out = [...new Set(out.map((t) => t.role))].map((role) => { const mine = out.filter((t) => t.role === role); return mine.find((t) => t.quick) ?? mine[0]!; });
  if (!out.length) throw new CliError(`no eval task matches${f.role ? ` role ${f.role}` : ""}${f.task ? ` task ${f.task}` : ""}; list them with: claude-manager eval list`, 1, "not_found");
  return out;
}
