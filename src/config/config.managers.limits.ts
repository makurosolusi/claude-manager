import { cpus, totalmem } from "node:os";

// Manager-host timings that used to be settings. Fixed: the owner never needed to tune them.

/** Minutes a quiet manager runs before the host suspends it. */
export const HOST_IDLE_SUSPEND_MIN = 30;
/** Minutes a quiet Workspace chat runs before it pauses (the prompt cache lapses after about 5, so resuming costs nothing extra). */
export const WORKSPACE_IDLE_STOP_MIN = 10;
/** Minutes a worker's approval waits for the owner before it is denied. */
export const APPROVAL_TIMEOUT_MIN = 60;
/** Minutes a harmless request of a chat manager's helper waits instead (approvals.wait.ts decides which). */
export const APPROVAL_LONG_WAIT_MIN = 480;
/** Automatic resumes after a crash inside `CRASH_WINDOW_MIN`; one more crash is a crash loop and stops them. */
export const CRASH_MAX_RESUMES = 3;
export const CRASH_WINDOW_MIN = 10;
/** Minutes between automatic brain checkpoints. */
export const BRAIN_CHECKPOINT_MIN_INTERVAL_MIN = 10;

const MANAGER_CPU_DIVISOR = 2;
const MANAGERS_PER_GB = 0.5;
const [MIN_AUTO_MANAGERS, MAX_AUTO_MANAGERS] = [2, 8];
const BYTES_PER_GB = 1024 ** 3;

/**
 * Default for `hostMaxManagers`: half the cores (2 to 8), and at most one manager per 2 GB of RAM.
 * ponytail: total RAM, not free: os.freemem() on macOS leaves out the reclaimable cache and reads near zero. Use live free memory if it ever matters.
 */
export function autoMaxManagers(cores = cpus().length, ramBytes = totalmem()): number {
  const byCpu = Math.min(MAX_AUTO_MANAGERS, Math.max(MIN_AUTO_MANAGERS, Math.floor(cores / MANAGER_CPU_DIVISOR)));
  return Math.max(1, Math.min(byCpu, Math.floor((ramBytes / BYTES_PER_GB) * MANAGERS_PER_GB)));
}
