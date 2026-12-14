import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { within } from "./chat.lines.ts";
import { ensureHostDir, hostDir } from "./host.paths.ts";
import type { HandoffSummary, RestartReport } from "./host.handoff.types.ts";

// Files a restart handoff passes between processes: the `restarting` marker (callers retry through the gap instead of
// failing) and the old host's handoff summary (read by the `host restart` that asked for it).

/**
 * A `restarting` marker older than this is a leftover of a restart that died: callers no longer wait on it. It is the
 * gap retry's deadline, so it outlasts a whole restart (handoff with a terminal's quiet-wait, the new host's start and boot).
 */
export const RESTARTING_STALE_MS = 3 * 60_000;
/** Each registered handoff hook (e.g. a poller finishing its send) gets at most this long before the children are handed off. */
export const HANDOFF_HOOK_TIMEOUT_MS = 5_000;

export const restartingPath = () => join(hostDir(), "restarting");
const summaryPath = () => join(hostDir(), "handoff-summary.json");
const lastPath = () => join(hostDir(), "last-restart.json");

/** The last finished host restart, whoever ran it (CLI, install, dashboard): what the dashboard shows. */
export interface LastRestart { at: string; pid: number; report: RestartReport }

/** Saves the last restart (0600); the dashboard reads it with `readLastRestart`. */
export function writeLastRestart(r: LastRestart): void {
  ensureHostDir();
  writeFileSync(lastPath(), JSON.stringify(r), { mode: 0o600 });
}

/** The last restart, or null when none was recorded. */
export function readLastRestart(): LastRestart | null {
  try {
    return JSON.parse(readFileSync(lastPath(), "utf8")) as LastRestart;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the last restart ${lastPath()} failed: ${(err as Error).message}`, { cause: err });
  }
}

/** Marks a restart in flight (0600, ISO time). */
export function markRestarting(): void {
  ensureHostDir();
  writeFileSync(restartingPath(), `${new Date().toISOString()}\n`, { mode: 0o600 });
}

export const clearRestarting = (): void => rmSync(restartingPath(), { force: true });

/** True while a fresh `restarting` marker exists. */
export function restartingNow(now = Date.now()): boolean {
  if (!existsSync(restartingPath())) return false;
  try {
    return now - statSync(restartingPath()).mtimeMs < RESTARTING_STALE_MS;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false; // removed between the two checks
    throw new Error(`reading the restart marker ${restartingPath()} failed: ${(err as Error).message}`, { cause: err });
  }
}

/** The old host's handoff result, for the CLI that asked for the restart. */
export function writeHandoffSummary(s: HandoffSummary): void {
  writeFileSync(summaryPath(), JSON.stringify(s), { mode: 0o600 });
}

/** Reads and removes the handoff summary; null when the old host wrote none (an old host, or a handoff that failed). */
export function takeHandoffSummary(): HandoffSummary | null {
  let text: string;
  try {
    text = readFileSync(summaryPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the handoff summary failed: ${(err as Error).message}`, { cause: err });
  }
  rmSync(summaryPath(), { force: true });
  return JSON.parse(text) as HandoffSummary;
}

export const clearHandoffSummary = (): void => rmSync(summaryPath(), { force: true });

/**
 * Runs every registered handoff hook in parallel and waits up to `ms` (each failure or the timeout is logged), so work in
 * flight, like an outbox send, ends before the host exits instead of being cut and sent twice.
 */
export async function runHandoffHooks(hooks: readonly (() => Promise<void>)[], log: (line: string) => void, ms = HANDOFF_HOOK_TIMEOUT_MS): Promise<void> {
  const all = Promise.all(hooks.map((h, i) => h().catch((err: unknown) => log(`handoff: hook ${i} failed: ${(err as Error)?.message ?? String(err)}`))));
  if ((await within(all, ms)) === "timeout") log(`handoff: hooks not done after ${ms} ms; handing off anyway`);
}
