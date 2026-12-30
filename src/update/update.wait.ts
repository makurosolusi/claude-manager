// What the update and the going-back run share: how long the new dashboard is waited for, and what is reported.

/** How long the new dashboard gets to answer before the old binary is put back. */
export const ANSWER_WAIT_MS = 60_000;
const POLL_MS = 1_000;

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The one-line report `update --finish` prints for the host restart ("… work lost 0"), when it printed it. */
export const hostLineOf = (out: string): string | undefined => out.split("\n").find((l) => l.includes("work lost"));

export async function waitAnswer(d: { answers: (version: string) => Promise<boolean>; sleep: (ms: number) => Promise<void>; now: () => number }, version: string): Promise<boolean> {
  for (const end = d.now() + ANSWER_WAIT_MS; d.now() < end; await d.sleep(POLL_MS)) {
    if (await d.answers(version)) return true;
  }
  return false;
}
