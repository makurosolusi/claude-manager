import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// Where `hook sound` says why it stayed silent: Claude Code throws away the stderr of an async hook.

/** The log stops growing here; nothing rotates it, so a broken setup cannot fill the disk. */
export const SOUND_LOG_MAX_BYTES = 256 * 1024;
export const soundLogPath = () => join(appDir(), "logs", "hook-sound.log");

/** Appends one timestamped line; false when the file is full or cannot be written (the caller then uses stderr). */
export function logSoundHook(line: string, now = new Date()): boolean {
  const path = soundLogPath();
  try {
    let size = 0;
    try {
      size = statSync(path).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(join(appDir(), "logs"), { recursive: true, mode: 0o700 });
    }
    if (size > SOUND_LOG_MAX_BYTES) return false;
    appendFileSync(path, `${now.toISOString()} ${line}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false; // the log is a courtesy: a failure to write it must never become a second failure of the hook
  }
}
