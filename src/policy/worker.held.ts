import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";

// What the governor tells the host about a hold: one small marker per manager, so the host can tell the owner when workers
// wait on memory for a long time. Hook fast path: node built-ins only. The marker is advice; a failure to write it never changes a decision.

/** Holds this close together belong to one episode; a longer quiet gap starts a new one. */
export const HOLD_EPISODE_GAP_MS = 15 * 60_000;

/** `host/workers/<managerId>.held.json`: when the episode began, the latest hold, the memory then, whether memory was the limit, and when the owner was told. */
export interface HeldMarker { since: number; last: number; availableBytes: number; memoryBound: boolean; alerted?: number }

export const heldFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.held.json`);

const isMarker = (v: unknown): v is HeldMarker => {
  const m = v as HeldMarker | null;
  return !!m && typeof m.since === "number" && typeof m.last === "number" && typeof m.availableBytes === "number" && typeof m.memoryBound === "boolean";
};

/** The marker of a manager, or null when there is none or it isn't ours. */
export function readHeld(managerId: string, path = heldFilePath(managerId)): HeldMarker | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return isMarker(v) ? v : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || err instanceof SyntaxError) return null;
    throw new Error(`read held marker of ${managerId}: ${(err as Error).message}`, { cause: err });
  }
}

/** Removes the marker of a manager. */
export const clearHeld = (managerId: string): void => rmSync(heldFilePath(managerId), { force: true });

/** Writes the marker atomically (dir 0700, file 0600). */
function writeHeld(path: string, marker: HeldMarker): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Notes that the owner was told about this episode, so the next minute does not tell them again. Reads the marker again first: a hold may have updated it since the tick began, and a cleared one stays cleared. */
export function markAlerted(managerId: string, now: number): void {
  const current = readHeld(managerId);
  if (current) writeHeld(heldFilePath(managerId), { ...current, alerted: now });
}

/** Records one hold: keeps the episode's `since` (and `alerted`) while holds come within the gap, else starts a new one. Never throws; a failure is one stderr line. */
export function noteHold(managerId: string, now: number, availableBytes: number, memoryBound: boolean): void {
  const path = heldFilePath(managerId);
  try {
    const old = readHeld(managerId, path);
    const same = old !== null && now - old.last <= HOLD_EPISODE_GAP_MS;
    writeHeld(path, { since: same ? old.since : now, last: now, availableBytes, memoryBound, ...(same && old.alerted !== undefined ? { alerted: old.alerted } : {}) });
  } catch (err) {
    // Name only: the message can quote the path.
    process.stderr.write(`claude-manager hook: worker governor could not record the hold (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
  }
}
