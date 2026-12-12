import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { watchDrainPath } from "../policy/policy.drain.ts";
import { hostDir } from "./host.paths.ts";

// The per-manager workers file the hooks read (`hostDir()/workers/<managerId>.json`): the PreToolUse unsafe-stop guard
// reads `unsafe`, the drain hook reads `drain`. The schema is a contract with `src/commands/hook*.ts`/`policy.drain.ts`.

/** Why a worker drains: the owner asked to stop it or to pause it. */
export type DrainWhy = "stop" | "pause";

/**
 * `{ unsafe, drain? }`. `unsafe`: every known id (task, agent, Agent tool_use) of each worker with an unsafe open Bash
 * call. `drain`: the agent ids of workers being stopped or paused (`stopping`); the hook tells them to wrap up.
 */
export interface WorkersFile {
  unsafe: string[];
  drain?: { id: string; why: DrainWhy }[];
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const workersUnsafePath = (managerId: string) => join(hostDir(), "workers", `${managerId}.json`);

/** Writes `data` as JSON atomically (dir 0700, file 0600), or removes `path` when `data` is null. */
export function writeWorkersJson(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    if (data === null) return rmSync(path, { force: true });
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`${data === null ? "remove" : "write"} ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Keeps one manager's workers file in step with its workers, writing only when the content changed. */
export class WorkersFileSync {
  private written = "";

  constructor(private readonly managerId: string, private readonly write: (managerId: string, file: WorkersFile | null) => void) {}

  /** `stopping` = the workers to drain: agent id and what the stop makes them. */
  sync(unsafe: string[], stopping: { id: string; stopTo: "stopped" | "paused" | null }[]): void {
    const drain = stopping.map((s) => ({ id: s.id, why: s.stopTo === "paused" ? ("pause" as const) : ("stop" as const) }));
    const file: WorkersFile = { unsafe, ...(drain.length ? { drain } : {}) };
    const key = JSON.stringify(file);
    if (key === this.written || (!unsafe.length && !drain.length && !this.written)) return;
    this.write(this.managerId, file);
    this.written = key;
  }

  remove(): void {
    this.write(this.managerId, null);
    this.written = "";
  }
}

/** Writes the workers file of `managerId` (an empty `drain` is left out), or removes it when `file` is null. */
export function writeUnsafeFile(managerId: string, file: WorkersFile | null): void {
  const data = file && (file.drain?.length ? file : { unsafe: file.unsafe });
  try {
    writeWorkersJson(workersUnsafePath(managerId), data);
  } catch (err) {
    throw new Error(`workers file of manager ${managerId}: ${msg(err)}`, { cause: err });
  }
}

/** One watchdog drain: the agent id and the detector kind (the hook turns the kind into the deny text). */
export interface WatchDrain { id: string; kind: string }

/** Writes the watchdog's drain file of `managerId` (`<managerId>.watch.json`), or removes it when `drains` is empty. */
export function writeWatchDrain(managerId: string, drains: WatchDrain[]): void {
  try {
    writeWorkersJson(watchDrainPath(managerId), drains.length ? { drain: drains } : null);
  } catch (err) {
    throw new Error(`watch drain file of manager ${managerId}: ${msg(err)}`, { cause: err });
  }
}
