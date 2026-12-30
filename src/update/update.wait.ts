import { brokenSince, type HealthAnswer, healthIn, healthyAgain } from "./update.health.ts";

// What the update and the going-back run share: how long the new dashboard is waited for, and what is reported.

/** How long the new dashboard gets to answer and be healthy before the old binary is put back. */
export const ANSWER_WAIT_MS = 60_000;
const POLL_MS = 1_000;
/** One poll takes about 8 s at most; a longer gap between two of them means the computer slept. */
const SLEPT_MS = 30_000;
/** Ends the last step of a run whose dashboard the owner stopped. */
export const STAYS_STOPPED = ". The dashboard stays stopped, as you left it";

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The one-line report `update --finish` prints for the host restart ("… work lost 0"), when it printed it. */
export const hostLineOf = (out: string): string | undefined => out.split("\n").find((l) => l.includes("work lost"));

/** Time gone since the call, counting only time the computer was awake; ask it at every poll. */
export function awakeTimer(now: () => number, pollMs = POLL_MS): () => number {
  let last = now();
  let total = 0;
  return () => {
    const at = now();
    const gap = at - last;
    last = at;
    total += gap < 0 || gap > SLEPT_MS ? pollMs : gap; // asleep, or the clock was set
    return total;
  };
}

export interface WaitDeps {
  /** True when a dashboard of `version` is running and answers. */
  answers: (version: string) => Promise<boolean>;
  /** The dashboard's own check of itself (update.health.ts). */
  health: () => Promise<HealthAnswer>;
  /** Restarts the dashboard's service; one that is down is started. */
  restartService: () => Promise<void>;
  /** `isStoppedOnPurpose` (service.manager.ts). */
  stopped: () => Promise<boolean>;
  /** Clears systemd's start limit, so the restart of a unit that crashed too often is not refused. */
  resetFailed: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Before the new dashboard is awaited. Never throws: without the reset the wait still decides. */
export async function clearStartLimit(d: WaitDeps): Promise<void> {
  try {
    await d.resetFailed();
  } catch (err) {
    console.error(`update: clearing the dashboard service's start limit failed: ${messageOf(err)}`);
  }
}

/** null: healthy; "stopped": stopped on purpose, so nothing to judge; else why it did not work. */
export type WaitResult = null | "stopped" | { why: string };

/** Waits until `version` answers and everything that worked `before` works again. `older`: see healthyAgain. */
export async function waitHealthy(d: WaitDeps, version: string, before: HealthAnswer, older = false): Promise<WaitResult> {
  const was = healthIn(before);
  let why = `${version} did not answer within ${ANSWER_WAIT_MS / 1000} s`;
  for (const waited = awakeTimer(d.now); waited() < ANSWER_WAIT_MS; await d.sleep(POLL_MS)) {
    if (await d.stopped()) return "stopped";
    if (!(await d.answers(version))) continue;
    const after = await d.health();
    if (healthyAgain(was, after, version, older)) return null;
    const health = healthIn(after);
    const broken = health ? brokenSince(was, health) : "it did not say whether it works";
    if (broken) why = `${version} started, but ${broken}`;
  }
  return (await d.stopped()) ? "stopped" : { why }; // stopped during the last poll's sleep
}

/**
 * `version` was put back: when no dashboard of it comes up by itself, its service is restarted (a start would leave one
 * still running the broken version), once, unless it is stopped on purpose. Never throws.
 */
export async function ensureRunning(d: WaitDeps, version: string): Promise<void> {
  const leftStopped = () => console.error(`update: the dashboard's service was stopped on purpose; not starting ${version}`);
  try {
    if (await d.stopped()) return leftStopped();
    for (const waited = awakeTimer(d.now); waited() < ANSWER_WAIT_MS; await d.sleep(POLL_MS)) {
      if (await d.answers(version)) return;
    }
    if (await d.stopped()) return leftStopped();
    console.error(`update: no dashboard of ${version} answers; restarting its service`);
    await d.restartService();
  } catch (err) {
    console.error(`update: restarting the dashboard's service on ${version} failed: ${messageOf(err)}`);
  }
}
