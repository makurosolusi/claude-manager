import { ownGroup } from "./process.group.ts";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { hookCommand } from "../policy/policy.hook.ts";

// Throttle stamp of the autopilot housekeeping; kept apart so the SessionStart hook can check it without loading the cleanup code.

export const HOUSEKEEP_INTERVAL_MS = 24 * 60 * 60_000;
export const housekeepStampPath = () => join(appDir(), "machine", "housekeep.stamp");

/** True when housekeeping has not run for 24 h (or never). One stat; any error other than "missing" counts as not due, so a broken dir never spawns on every session. */
export function housekeepDue(now = Date.now()): boolean {
  try {
    return now - statSync(housekeepStampPath()).mtimeMs >= HOUSEKEEP_INTERVAL_MS;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Marks housekeeping as done now (the file's mtime is the clock). */
export function touchHousekeepStamp(): void {
  mkdirSync(join(appDir(), "machine"), { recursive: true, mode: 0o700 });
  writeFileSync(housekeepStampPath(), `${new Date().toISOString()}\n`, { mode: 0o600 });
}

/** Starts `claude-manager housekeep --force` detached and returns at once (the caller stamps first, so the child must not be throttled by it). */
export function spawnHousekeep(): void {
  const { command, args } = hookCommand(process.execPath, false, ["housekeep", "--force"]);
  Bun.spawn([command, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore", env: process.env, ...ownGroup() }).unref();
}
