// Constants of the deterministic watchdog (plan §3, calibrated in §11). Smart defaults as named constants, no settings.

const MIN = 60_000;

/** How often the host tick runs the detectors. */
export const WATCH_INTERVAL_MS = MIN;
/** The manager has this long to act on an alert before the owner is notified. */
export const ACT_WINDOW_MS = 5 * MIN;
/** No transcript growth for this long (while not waiting on a shell or a child) is a hang. */
export const HANG_NO_PROGRESS_MS = 10 * MIN;
/** Polling: the same command this often in POLL_WINDOW_MS with no edit alerts; POLL_AUTO is a clear case (drain). */
export const POLL_WINDOW_MS = 10 * MIN;
export const POLL_ALERT = 4;
export const POLL_AUTO = 6;
/** Sleep-and-check: this many `sleep N` (N ≥ SLEEP_MIN_S) in the window alert. */
export const SLEEP_POLL_ALERT = 3;
export const SLEEP_MIN_S = 10;
/** Output polls (BashOutput/TaskOutput) in the window that alert and drain. */
export const SHELL_POLL_AUTO = 6;
/** Overtime: past the expected time alerts; past OVERTIME_AUTO× with no progress for OVERTIME_STALL_MS drains. */
export const OVERTIME_AUTO = 2;
export const OVERTIME_STALL_MS = 15 * MIN;
/** Long command: an open Bash call past LONG_CMD_FACTOR× its class expectation, and at least LONG_CMD_MIN_MS. */
export const LONG_CMD_FACTOR = 3;
export const LONG_CMD_MIN_MS = 10 * MIN;
/** A background shell whose output file grew within this long still runs; at most SHELLS_MAX are tracked per session. */
export const SHELL_LIVE_MS = 2 * MIN;
export const SHELLS_MAX = 20;
export const CMD_CLASS_MS = { download: 3 * MIN, test: 5 * MIN, other: 2 * MIN } as const;
/** Pseudo-work: this many work tokens in PSEUDO_WINDOW_MS with no progress (calibrated on 49 real workers). */
export const PSEUDO_TOKENS = 300_000;
export const PSEUDO_WINDOW_MS = 15 * MIN;
/** A drained worker still running this long after the drain is stopped hard. */
export const DRAIN_GRACE_MS = 2 * MIN;
/** A worker listed running whose stop beat is this old is dead (its end never reached the manager). */
export const WAIT_DEAD_GRACE_MS = 2 * MIN;
/** Off switch for every host action (drain, stop); alerts and owner notices stay. */
export const AUTO_ACT = true;
/** Distinct commands, paths and texts remembered per worker to judge "new" (progress). */
export const SEEN_MAX = 500;

/** Expected duration per role, in minutes; `time cap:` in the brief or a declared plan overrides it. */
export const ROLE_TIME_CAP_MIN: Readonly<Record<string, number>> = {
  architect: 30, researcher: 25, coder: 45, debugger: 45, tester: 30, reviewer: 20, writer: 20, steward: 15, releaser: 40, Explore: 10,
};
export const DEFAULT_TIME_CAP_MIN = 30;
