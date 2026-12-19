import { HostDownError, hostCall } from "../host/host.client.ts";
import { getJobOrRemoved, runJobNow } from "./job.store.ts";
import type { Job, JobActor } from "./job.types.ts";

// Run now / Send now: make the job due, then ask the host to run its job tick at once (`jobs.kick`), so a telegram job
// sends and an agent job starts before this returns. The tick keeps every cap and the de-dupe. When the host can't be
// reached, the job stays due and its minute tick runs it.

/** Long enough for an agent job's session to start; past it the run still goes on, it just shows a moment later. */
export const KICK_TIMEOUT_MS = 15_000;

/** `note` (when it did not run at once) completes "Job j1 …": when it will run. */
export interface RunNow { job: Job; ran: boolean; note?: string }

export async function runNowAndKick(id: string, by: JobActor, kick = () => hostCall<{ ran: boolean }>({ verb: "jobs.kick", args: {} }, { gapRetry: false, timeoutMs: KICK_TIMEOUT_MS })): Promise<RunNow> {
  const job = await runJobNow(id, by);
  try {
    const ran = (await kick()).ran;
    return { job: ran ? await getJobOrRemoved(id) : job, ran }; // after the tick: its runs and next time
  } catch (err) {
    if (err instanceof HostDownError) return { job, ran: false, note: "runs once the host is running" };
    return { job, ran: false, note: `runs within a minute (the host did not run it at once: ${(err as Error).message})` };
  }
}
