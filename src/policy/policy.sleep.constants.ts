// Sleep mode constants. Node-free on purpose: the browser bundle imports this file.

/** Default sleep length when no end time is given. */
export const SLEEP_DEFAULT_HOURS = 8;
/** Longest allowed sleep window. */
export const SLEEP_MAX_HOURS = 24;
/** Shortest allowed sleep window. */
export const SLEEP_MIN_MINUTES = 10;
/** Default Stop-hook continuations per sleep. */
export const SLEEP_DEFAULT_CONTINUES = 10;
/** Upper bound for continuations per sleep. */
export const SLEEP_MAX_CONTINUES = 50;
/** Line that ends a sleep report and lets the session stop. */
export const SLEEP_DONE_MARKER = "SLEEP-REPORT: DONE";
/** A finished sleep stays in the wake summary for this many hours. */
export const SLEEP_SUMMARY_HOURS = 24;
/** Newest sleeps kept by `pruneSleeps`. */
export const SLEEP_KEEP = 5;
/** One hour in ms. */
export const HOUR_MS = 3_600_000;
/** Shape of a session id accepted as a report file name. */
export const SLEEP_SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
