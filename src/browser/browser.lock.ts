import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A lock whose holder is alive is never taken over before this age. */
export const LOCK_DEAD_AGE_MS = 60_000;
const LOCK_SPIN_MS = 5;
/** Tests shorten the wait; the work under a lock takes milliseconds. */
export const lockTuning = { waitMs: 5_000 };

const sleepSync = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The holder's "<pid> <ms>" stamp, or null when the file is not (yet) readable as one. */
function stampOf(lock: string): { text: string; pid: number; at: number } | null {
  let text: string;
  try {
    text = readFileSync(lock, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read lock ${lock}: ${(e as Error).message}`);
  }
  const [pid, at] = text.split(" ").map(Number);
  return Number.isInteger(pid) && Number.isFinite(at) ? { text, pid: pid!, at: at! } : { text, pid: 0, at: statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now() };
}

/**
 * Runs fn holding `lock` (a file made with O_EXCL that holds "<pid> <time>"). A lock is taken over only when its holder
 * pid is dead or it is older than a minute, never while the holder is alive and recent.
 */
export function withFileLock<T>(lock: string, what: string, fn: () => T): T {
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + lockTuning.waitMs;
  for (;;) {
    try {
      writeFileSync(lock, `${process.pid} ${Date.now()}`, { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`cannot lock ${what}: ${(e as Error).message}`);
      const held = stampOf(lock);
      const dead = held && (held.pid === 0 ? Date.now() - held.at > LOCK_DEAD_AGE_MS : !pidAlive(held.pid) || Date.now() - held.at > LOCK_DEAD_AGE_MS);
      // Re-read before removing: if the lock changed hands since, it is not the one we judged.
      if (dead && stampOf(lock)?.text === held.text) rmSync(lock, { force: true });
      else if (Date.now() > deadline) throw new Error(`${what} is locked by another process`);
      else sleepSync(LOCK_SPIN_MS);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}
