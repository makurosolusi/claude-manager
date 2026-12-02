import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { readTail } from "../storage/jsonl.tail.ts";
import type { JobRun } from "./job.types.ts";

// Run ledger: append-only JSONL, one line when a run starts and one when it ends (the newest line of an id wins).
// Rotates to `.1` past 1 MB like events.jsonl.

export const LEDGER_ROTATE_BYTES = 1024 * 1024;
export const jobsDir = () => join(appDir(), "jobs");
export const ledgerPath = () => join(jobsDir(), "jobs.runs.jsonl");
const lockPath = () => `${ledgerPath()}.lock`;

function parseRun(line: string): JobRun | null {
  try {
    const v = JSON.parse(line) as JobRun;
    if (typeof v?.id === "string" && typeof v.jobId === "string") return v;
  } catch {
    // falls through to the warning below
  }
  console.error(`[claude-manager] jobs ledger: skipped an unreadable line (${line.length} chars) in ${ledgerPath()}`);
  return null;
}

/** Appends the current state of a run. */
export async function appendRun(run: JobRun): Promise<void> {
  mkdirSync(jobsDir(), { recursive: true, mode: 0o700 });
  await withFileLock(lockPath(), async () => {
    try {
      if (statSync(ledgerPath()).size > LEDGER_ROTATE_BYTES) renameSync(ledgerPath(), `${ledgerPath()}.1`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`could not rotate ${ledgerPath()}: ${(err as Error).message}`, { cause: err });
    }
    try {
      appendFileSync(ledgerPath(), `${JSON.stringify(run)}\n`, { mode: 0o600 });
    } catch (err) {
      throw new Error(`could not append run ${run.id} of job ${run.jobId} to ${ledgerPath()}: ${(err as Error).message}`, { cause: err });
    }
  });
}

/** The latest state of a run, or undefined. */
export function getRun(id: string): JobRun | undefined {
  return readTail<JobRun>(ledgerPath(), { parse: parseRun, match: (r) => r.id === id, limit: 1 }).items[0];
}

/** Runs of a job, newest first, one entry per run (its latest state). */
export function listRuns(jobId: string, limit = 20): JobRun[] {
  // A run has at most two lines, so 2 * limit matching lines hold at least `limit` runs.
  const lines = readTail<JobRun>(ledgerPath(), { parse: parseRun, match: (r) => r.jobId === jobId, limit: limit * 2 }).items;
  const seen = new Set<string>();
  return lines.filter((r) => !seen.has(r.id) && !!seen.add(r.id)).slice(0, limit);
}

/** Runs still marked running, across jobs (for the concurrency count and for closing orphans after a host restart). */
export function runningRuns(scan = 400): JobRun[] {
  const lines = readTail<JobRun>(ledgerPath(), { parse: parseRun, limit: scan }).items;
  const seen = new Set<string>();
  return lines.filter((r) => !seen.has(r.id) && !!seen.add(r.id)).filter((r) => r.status === "running");
}
