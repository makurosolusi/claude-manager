import { brokenSince, type Health, healthyAgain } from "./update.health.ts";

// What the update and the going-back run share: how long the new dashboard is waited for, and what is reported.

/** How long the new dashboard gets to answer and be healthy before the old binary is put back. */
export const ANSWER_WAIT_MS = 60_000;
const POLL_MS = 1_000;

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The one-line report `update --finish` prints for the host restart ("… work lost 0"), when it printed it. */
export const hostLineOf = (out: string): string | undefined => out.split("\n").find((l) => l.includes("work lost"));

export interface WaitDeps {
  /** True when a dashboard of `version` is running and answers. */
  answers: (version: string) => Promise<boolean>;
  /** The dashboard's own check of itself, or null when it can't say. */
  health: () => Promise<Health | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Waits until `version` answers and everything that worked `before` works again; null then, else why it did not. */
export async function waitHealthy(d: WaitDeps, version: string, before: Health | null): Promise<string | null> {
  let why = `${version} did not answer within ${ANSWER_WAIT_MS / 1000} s`;
  for (const end = d.now() + ANSWER_WAIT_MS; d.now() < end; await d.sleep(POLL_MS)) {
    if (!(await d.answers(version))) continue;
    const after = await d.health();
    if (healthyAgain(before, after, version)) return null;
    const broken = after && brokenSince(before, after);
    if (broken) why = `${version} started, but ${broken}`;
  }
  return why;
}
