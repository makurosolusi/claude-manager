import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import { jobsDir } from "./job.ledger.ts";
import { ANSWER_MAX, ANSWERS_KEPT } from "./job.limits.ts";

// A run's full answer, one file per run beside the ledger: jobs/answers/<jobId>/<runId>.txt.

const JOB_ID = /^j\d+$/;
const RUN_ID = /^r\d+$/;
const FILE = /^r(\d+)\.txt$/;

/** The job's answer folder and the run's file; ids are checked first so none can leave the answers folder. */
function pathOf(jobId: string, runId: string): { dir: string; file: string } {
  if (!JOB_ID.test(jobId) || !RUN_ID.test(runId)) throw new CliError(`not a job and run id: ${JSON.stringify(`${jobId}/${runId}`.slice(0, 60))}`);
  const dir = join(jobsDir(), "answers", jobId);
  return { dir, file: join(dir, `${runId}.txt`) };
}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

/** Keeps the run's answer, masked and capped, and drops the job's oldest past ANSWERS_KEPT. False when there is nothing to keep. */
export function keepAnswer(jobId: string, runId: string, text: string): boolean {
  const { dir, file } = pathOf(jobId, runId);
  const answer = maskText(text.trim(), { prose: true }).text.slice(0, ANSWER_MAX);
  if (!answer) return false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, answer, { mode: 0o600 });
    chmodSync(file, 0o600);
    const kept = readdirSync(dir).filter((f) => FILE.test(f)).sort((a, b) => Number(FILE.exec(b)![1]) - Number(FILE.exec(a)![1]));
    for (const old of kept.slice(ANSWERS_KEPT)) rmSync(join(dir, old), { force: true });
  } catch (err) {
    throw new Error(`could not keep the answer of run ${runId} of job ${jobId}: ${(err as Error).message}`, { cause: err });
  }
  return true;
}

/** The kept answer, or undefined when it was never kept or is gone. */
export function readAnswer(jobId: string, runId: string): string | undefined {
  const { file } = pathOf(jobId, runId);
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if (missing(err)) return undefined;
    throw new Error(`could not read the answer of run ${runId} of job ${jobId}: ${(err as Error).message}`, { cause: err });
  }
}
