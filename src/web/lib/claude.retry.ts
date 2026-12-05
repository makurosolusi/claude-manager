export interface RetryInfo {
  attempt: number;
  max: number;
  /** HTTP status of the failed API call, when the CLI reported one. */
  status: number | null;
  /** Error code or type, such as `rate_limit_error`, `overloaded` or `authentication_failed`. */
  error: string;
}

const has = (r: RetryInfo, status: number[], word: RegExp) => (r.status !== null && status.includes(r.status)) || word.test(r.error);

/** The chat line for an API call Claude is retrying; wording follows the cause, never carries ids or keys. */
export function retryNote(r: RetryInfo): string {
  const last = r.max > 0 && r.attempt >= r.max;
  const count = r.max > 0 ? ` (${r.attempt} of ${r.max})` : "";
  if (has(r, [429], /rate_limit/i)) {
    return last
      ? "Claude's rate limit is still in effect. Try again in a few minutes, or switch to a lighter model."
      : `Your Claude account hit its rate limit. Retrying${count}…`;
  }
  if (has(r, [529], /overloaded/i)) return `Claude is overloaded right now. Retrying${count}…`;
  if (has(r, [401, 403], /authentication|permission/i)) return "Claude rejected the sign-in. Sign in again from Settings.";
  return `Something went wrong on Claude's side. Trying again${count}.`;
}

/** What a message waits on after the host accepted it: the current turn, until the host echoes it. */
export const pendingLabel = (accepted: boolean, running: boolean): string =>
  accepted && running ? "Queued: sends after the current reply" : "Sending…";
