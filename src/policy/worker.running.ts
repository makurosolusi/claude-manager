// The running helpers of every manager, from their running files, for the machine views (not the hook's fast path).
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { runningFilePath, runningWorkers } from "./worker.governor.ts";

/** Only an id of this shape ever becomes part of a path. */
export const CHAT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const RUNNING_SUFFIX = ".running.json";

/** Running helpers of one manager; a file that can't be read counts as none. */
export function countRunning(id: string, now: number): number {
  try {
    return runningWorkers(id, now).length;
  } catch (err) {
    console.warn(`machine: helpers of ${id} not counted: ${(err as NodeJS.ErrnoException).code ?? (err as Error).name}`);
    return 0;
  }
}

/** The managers that have a running file. */
export function runningIds(): string[] {
  try {
    return readdirSync(dirname(runningFilePath("any"))).filter((f) => f.endsWith(RUNNING_SUFFIX)).map((f) => f.slice(0, -RUNNING_SUFFIX.length)).filter((id) => CHAT_ID.test(id));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`machine: helpers not counted: ${(err as NodeJS.ErrnoException).code ?? (err as Error).name}`);
    return [];
  }
}

/** The most helpers any one manager runs now (0 when none): the limit is per manager. */
export const mostRunning = (now: number): number => runningIds().reduce((most, id) => Math.max(most, countRunning(id, now)), 0);
