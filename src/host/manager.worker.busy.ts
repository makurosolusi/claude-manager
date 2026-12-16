import type { ManagersSettings } from "../config/config.managers.ts";

/**
 * How many idle windows (`hostIdleSuspendMin`) a running worker may stay silent and still keep its manager
 * awake. A silent worker is usually in one long Bash call (a build, a test suite) that can outlast one idle window; 3x
 * covers that with room, while a worker silent that long is most likely wedged and shouldn't pin a child forever.
 */
export const WORKER_BUSY_IDLE_WINDOWS = 3;
const MINUTE_MS = 60_000;
/** `WORKER_BUSY_MAX_MS`: after this long without a task or worker event, a running worker no longer counts as busy. */
export const workerBusyMaxMs = (s: ManagersSettings) => WORKER_BUSY_IDLE_WINDOWS * s.hostIdleSuspendMin * MINUTE_MS;
