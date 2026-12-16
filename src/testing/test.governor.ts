import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { availableMemory } from "../storage/machine.memory.ts";

/** Refuse to start a test run when less than this share of memory is free. */
export const MIN_FREE_MEMORY = 0.05;
/** Refuse when the 1-minute load average is above this many runs per CPU. */
export const MAX_LOAD_PER_CPU = 1.5;
/** How long a run waits for the lock or for the machine to calm down before it refuses. */
export const WAIT_LIMIT_MS = 60_000;
const POLL_MS = 2_000;

/** Where the run lock lives: one per machine, shared by every project. */
export const runLockPath = () => join(appDir(), "test-run.lock");
const infoPath = (lock: string) => `${lock}.info`;

export interface Machine { freeMemory: number; load: number; cpus: number }
/** Free memory is what is available (macOS: not os.freemem(), which counts reclaimable cache as used). */
export const readMachine = (): Machine => ({ freeMemory: availableMemory() / totalmem(), load: loadavg()[0] ?? 0, cpus: cpus().length || 1 });

/** Why a run must wait on this machine, or null when it has room. */
export function busyReason(m: Machine): string | null {
  if (m.freeMemory < MIN_FREE_MEMORY) return `Only ${Math.round(m.freeMemory * 100)}% memory free (need ${Math.round(MIN_FREE_MEMORY * 100)}%)`;
  if (m.load > m.cpus * MAX_LOAD_PER_CPU) return `Machine is busy: load ${m.load.toFixed(1)} on ${m.cpus} CPUs (limit ${(m.cpus * MAX_LOAD_PER_CPU).toFixed(1)})`;
  return null;
}

export interface GovernorOptions {
  /** Project shown to anyone refused because of this run. */
  project: string;
  waitMs?: number;
  pollMs?: number;
  lockPath?: string;
  /** Test seam: the machine's state. */
  machine?: () => Machine;
}

/** Who holds the run lock, for the refusal message. */
function holder(lock: string): string {
  try {
    const i = JSON.parse(readFileSync(infoPath(lock), "utf8")) as { pid: number; project: string };
    return `Another test run (pid ${i.pid}, project ${i.project}) is running`;
  } catch {
    return "Another test run is running"; // its info is not written yet, or it just ended
  }
}

/** Waits until the machine has room, up to `waitMs`; throws the plain reason when it never does. */
async function waitForRoom(o: Required<Pick<GovernorOptions, "waitMs" | "pollMs" | "machine">>): Promise<void> {
  const deadline = performance.now() + o.waitMs;
  for (let why = busyReason(o.machine()); why; why = busyReason(o.machine())) {
    if (performance.now() >= deadline) throw new CliError(`${why}; waited ${Math.round(o.waitMs / 1000)}s. Try again later.`, 1, "locked");
    await Bun.sleep(o.pollMs);
  }
}

/**
 * Runs `fn` when this machine has room and no other test run holds the machine-wide lock. Waits up to `waitMs`, then
 * refuses with the reason. The lock is released when `fn` returns or throws (the command turns signals into a return).
 */
export async function withTestRunSlot<T>(o: GovernorOptions, fn: () => Promise<T>): Promise<T> {
  const lock = o.lockPath ?? runLockPath();
  const waitMs = o.waitMs ?? WAIT_LIMIT_MS;
  const machine = o.machine ?? readMachine;
  try {
    return await withFileLock(lock, async () => {
      writeFileSync(infoPath(lock), JSON.stringify({ pid: process.pid, project: o.project }));
      try {
        await waitForRoom({ waitMs, pollMs: o.pollMs ?? POLL_MS, machine });
        return await fn();
      } finally {
        rmSync(infoPath(lock), { force: true });
      }
    }, { timeoutMs: waitMs });
  } catch (err) {
    if (err instanceof CliError && err.reason === "conflict" && /pid \d+ holds/.test(err.message)) {
      throw new CliError(`${holder(lock)}; waited ${Math.round(waitMs / 1000)}s. Try again later.`, 1, "locked");
    }
    throw err;
  }
}
