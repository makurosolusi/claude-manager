// Reads what failed in a CI run from each failed job's whole log: `gh run view --log-failed` cuts long logs and hides failures.
import { failedTestNames } from "./release.lib";

/** Runs `gh` with these arguments and returns its stdout; throws on a non-zero exit or a timeout. */
export type Gh = (args: string[]) => Promise<string>;

/** `names`: failed tests of all jobs. `unnamed`: failed jobs whose log names no test (type check, build, setup). */
export type CiFailures = { names: string[]; unnamed: string[] };

const NOT_A_FAILURE = ["success", "skipped", "neutral"];

async function jobLog(runId: string, job: { databaseId: number; name: string }, gh: Gh): Promise<string> {
  const what = `cannot read the log of job "${job.name}" (${job.databaseId}) of run ${runId}`;
  let log: string;
  try {
    log = await gh(["api", `repos/{owner}/{repo}/actions/jobs/${job.databaseId}/logs`]);
  } catch (err) {
    throw new Error(`${what}: ${(err as Error).message}`, { cause: err });
  }
  if (!log.trim()) throw new Error(`${what}: the log is empty`);
  return log;
}

export async function readCiFailures(runId: string, gh: Gh): Promise<CiFailures> {
  const { jobs } = JSON.parse(await gh(["run", "view", runId, "--json", "jobs"])) as { jobs: { databaseId: number; name: string; conclusion: string }[] };
  const names = new Set<string>();
  const unnamed: string[] = [];
  for (const job of jobs.filter((j) => !NOT_A_FAILURE.includes(j.conclusion))) {
    const failed = failedTestNames(await jobLog(runId, job, gh));
    if (!failed.length) unnamed.push(`${job.name} (${job.conclusion})`);
    for (const n of failed) names.add(n);
  }
  return { names: [...names], unnamed };
}

/** The id of the run of `sha` that is not in `known` (runs that existed before this one was started); null while there is none. */
export function pickRun(runs: { databaseId: number; headSha: string }[], sha: string, known: string[]): string | null {
  const run = runs.find((r) => r.headSha === sha && !known.includes(String(r.databaseId)));
  return run ? String(run.databaseId) : null;
}

/** One line per failure, for the release's error message; never empty. */
export function ciReport({ names, unnamed }: CiFailures): string {
  const lines = [
    ...names.map((n) => `  (fail) ${n}`),
    ...unnamed.map((j) => `  job ${j}: no failed test name in its log; see the run log`),
  ];
  return lines.length ? lines.join("\n") : "  (no job of this run reports a failure; check that check (1) ran)";
}
