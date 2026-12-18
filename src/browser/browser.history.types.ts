// Browser-safe half of browser.history.ts: the dashboard imports these values, so this file must not import node: modules.

/**
 * How a session ended: done (closed by its driver after the last step went well), failed (the last step failed or was
 * refused), stopped (closed by the reaper or the session cap, or gone without a close) or open (still live).
 */
export type HistoryOutcome = "done" | "failed" | "stopped" | "open";
export const HISTORY_OUTCOMES: readonly HistoryOutcome[] = ["done", "failed", "stopped", "open"];
