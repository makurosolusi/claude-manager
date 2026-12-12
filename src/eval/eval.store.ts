import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import type { RunSummary, TrialRow } from "./eval.types.ts";

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

export const evalsRoot = () => join(appDir(), "evals");
const runDir = (runId: string) => join(evalsRoot(), runId);

/** A sortable id: UTC time to the second, plus the label when there is one. */
export function newRunId(label: string, now = new Date()): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return `${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}${slug ? `-${slug}` : ""}`;
}

export function startRun(runId: string): void {
  mkdirSync(runDir(runId), { recursive: true, mode: DIR_MODE });
  chmodSync(runDir(runId), DIR_MODE);
}

/** Appended at once, so an interrupted run keeps the trials it finished. */
export function appendTrial(row: TrialRow): void {
  const f = join(runDir(row.runId), "trials.jsonl");
  appendFileSync(f, `${JSON.stringify(row)}\n`, { mode: FILE_MODE });
  chmodSync(f, FILE_MODE);
}

/** Most bytes of a final report kept per trial. */
export const REPORT_MAX_BYTES = 8192;

/** The agent's final report, secrets masked and capped, so a failing check can be judged against what was said. */
export function writeReport(runId: string, task: string, trial: number, text: string): void {
  const dir = join(runDir(runId), "reports");
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const f = join(dir, `${task}-${trial}.txt`);
  const kept = Buffer.from(maskText(text, { prose: true }).text).subarray(0, REPORT_MAX_BYTES).toString("utf8");
  writeFileSync(f, kept, { mode: FILE_MODE });
  chmodSync(f, FILE_MODE);
}

export function writeSummary(s: RunSummary): void {
  const f = join(runDir(s.runId), "summary.json");
  writeFileSync(f, JSON.stringify(s, null, 2), { mode: FILE_MODE });
  chmodSync(f, FILE_MODE);
}

/** Every finished run (one with a summary), oldest first. */
export function listRuns(): RunSummary[] {
  if (!existsSync(evalsRoot())) return [];
  return readdirSync(evalsRoot()).sort().flatMap((id) => {
    const f = join(runDir(id), "summary.json");
    if (!existsSync(f)) return [];
    try {
      return [JSON.parse(readFileSync(f, "utf8")) as RunSummary];
    } catch (err) {
      throw new CliError(`eval run ${id}: summary.json is not valid JSON (${(err as Error).message})`, 1, "server");
    }
  });
}

/** A run by its full id, its label, or an unambiguous id prefix (a label means its newest run). */
export function findRun(ref: string): RunSummary {
  const runs = listRuns();
  const exact = runs.find((r) => r.runId === ref);
  if (exact) return exact;
  const byLabel = runs.filter((r) => r.label === ref);
  if (byLabel.length) return byLabel[byLabel.length - 1]!;
  const byPrefix = runs.filter((r) => r.runId.startsWith(ref));
  if (byPrefix.length === 1) return byPrefix[0]!;
  throw new CliError(byPrefix.length ? `eval run "${ref}" is ambiguous; use the full id` : `no eval run "${ref}"; list them with: claude-manager eval list`, 1, "not_found");
}
