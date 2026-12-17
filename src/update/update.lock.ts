import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { LOCK_STALE_MS, withFileLock } from "../storage/file.lock.ts";
import { isStale, readSnapshot } from "../storage/file.lock.owner.ts";

// One update at a time, whoever starts it: `claude-manager update` in a terminal and the dashboard's Update helper both
// hold this lock for the whole run, so they can't swap the binary at once. A lock whose process died is taken over.

export const updateLockPath = () => join(appDir(), "run", "update.lock");

/** True when a live update holds the lock; a lock left by a dead process is not held (the next update takes it over). */
export async function updateLockHeld(path: string = updateLockPath()): Promise<boolean> {
  const snap = await readSnapshot(path);
  return snap !== undefined && !isStale(snap, LOCK_STALE_MS);
}

/** Runs `fn` holding the update lock; fails with a 409-style CliError when another update holds it. */
export async function withUpdateLock<T>(fn: () => Promise<T>, path: string = updateLockPath()): Promise<T> {
  let held = false; // only a failure to take the lock means "already running"; fn's own conflicts (sleep mode) pass through
  try {
    return await withFileLock(path, () => { held = true; return fn(); }, { timeoutMs: 0 } /* a second update is refused at once, not queued */);
  } catch (err) {
    if (!held && err instanceof CliError && err.reason === "conflict") throw new CliError(`an update is already running (lock ${path}); wait for it to finish`, 1, "conflict");
    throw err;
  }
}
