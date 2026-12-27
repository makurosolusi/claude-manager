// The host's own reasons for a failed scheduled run: stored in English, translated only where the web shows them.

export const JOB_REASON = {
  signin: "Claude is not signed in",
  limit: "the Claude usage limit is reached",
  connection: "the connection to Claude failed",
  noAnswer: "no answer came back",
} as const;

type JobReasonKey = keyof typeof JOB_REASON;

export const timedOutReason = (min: number): string => `no result within ${min} min`;

const TIMED_OUT = /^no result within (\d+(?:\.\d+)?) min$/;

/** Which of the host's reasons `summary` is; null for any other text. */
export function readJobReason(summary: string): { key: JobReasonKey } | { key: "timeout"; min: number } | null {
  const min = TIMED_OUT.exec(summary)?.[1];
  if (min !== undefined) return { key: "timeout", min: Number(min) };
  const key = (Object.keys(JOB_REASON) as JobReasonKey[]).find((k) => JOB_REASON[k] === summary);
  return key ? { key } : null;
}
