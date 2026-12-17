import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { availableMemory } from "../storage/machine.memory.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { noteHold } from "./worker.held.ts";

// PreToolUse on a manager's Agent|Task launch: hold the launch when this manager already runs as many workers as the
// machine can carry. Hook fast path: one small file read; memory and load are read only when a worker already runs, and
// the memory reading is cached on disk for 30 s (machine.memory.ts), so no process is spawned per call.

/** Most workers one manager runs at once, however big the machine. */
export const WORKERS_MAX = 4;
/** Bytes of available memory each running worker is assumed to need. */
export const BYTES_PER_WORKER = 1.5 * 1024 ** 3;
/** Load per CPU the machine may carry before workers are held back. */
export const LOAD_PER_CPU = 1.5;
/** A "running" worker whose last event or heartbeat is older than this is not counted: stale data never blocks work. */
export const RUNNING_FRESH_MS = 10 * 60_000;
export const GOVERNOR_RULE = "worker:governor";

export interface MachineLoad { availableBytes: number; load1: number; cores: number }

/** How many workers the machine can run: min(4, 1 per 1.5 GB available, cores x 1.5 - load), never below 1. */
export function workerCap(m: MachineLoad): number {
  const byMemory = Math.floor(m.availableBytes / BYTES_PER_WORKER);
  const byLoad = Math.floor(m.cores * LOAD_PER_CPU - m.load1);
  return Math.max(1, Math.min(WORKERS_MAX, byMemory, byLoad));
}

/** True when memory alone sets the cap: strictly below both the load term and the hard maximum, so freeing memory would let more workers run. */
export function memoryBound(m: MachineLoad): boolean {
  const byMemory = Math.floor(m.availableBytes / BYTES_PER_WORKER);
  return byMemory < Math.floor(m.cores * LOAD_PER_CPU - m.load1) && byMemory < WORKERS_MAX;
}

const FREE_MEMORY_HINT = " The owner can free memory on the dashboard: Machine › Apps using memory.";

/** The plain reason a launch is held. */
export function holdReason(running: number, m: MachineLoad): string {
  const gb = (m.availableBytes / 1024 ** 3).toFixed(1);
  return `Holding this worker: ${running} running, the machine has ${gb} GB available and load ${m.load1.toFixed(1)} (cap ${workerCap(m)}). Wait for one to finish.${memoryBound(m) ? FREE_MEMORY_HINT : ""}`;
}

const readMachine = (): MachineLoad => ({ availableBytes: availableMemory(), load1: loadavg()[0] ?? 0, cores: cpus().length || 1 });

/** `host/workers/<managerId>.running.json` (written by src/host/workers.running.ts): `{ running: { id, t }[] }`: Agent tool_use id and last-seen time in ms. */
export const runningFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.running.json`);

/** The workers in the manager's running file seen within `RUNNING_FRESH_MS` (their tool_use ids); none when the file is missing or not ours. */
export function runningWorkers(managerId: string, now: number): string[] {
  let text: string;
  try {
    text = readFileSync(runningFilePath(managerId), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err; // the hook goes on without the governor
  }
  const running = (JSON.parse(text) as { running?: unknown } | null)?.running;
  if (!Array.isArray(running)) return [];
  return running.filter((e): e is { id: string; t: number } => !!e && typeof e.t === "number" && now - e.t < RUNNING_FRESH_MS).map((e) => String(e.id));
}

/** The denial for a manager's Agent launch when too many workers run for this machine, or null. `machine` is a test seam. */
export function governorResult(input: HookInput, env: Record<string, string | undefined>, now = Date.now(), machine: () => MachineLoad = readMachine): PolicyResult | null {
  if ((input.tool_name !== "Agent" && input.tool_name !== "Task") || (input.agent_id !== undefined && input.agent_id !== null)) return null;
  const managerId = env[HOST_SESSION_ENV] || input.session_id;
  if (typeof managerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(managerId)) return null;
  const self = typeof input.tool_use_id === "string" && input.tool_use_id ? input.tool_use_id : null;
  let running: number;
  try {
    // The host records this very call before its hook runs: leave it out. Without its id it may be in the count, so allow one more.
    const ids = runningWorkers(managerId, now);
    running = self ? ids.filter((id) => id !== self).length : Math.max(0, ids.length - 1);
  } catch (err) {
    // Fail open: a file we cannot read must never block a launch. Name only, the message can quote the file.
    process.stderr.write(`claude-manager hook: worker governor allowed the launch, running file unreadable (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return null;
  }
  if (!running) return null; // "refuse only when running > cap" without an id is the same as running - 1 >= cap
  const m = machine();
  if (running < workerCap(m)) return null;
  noteHold(managerId, now, m.availableBytes, memoryBound(m)); // never throws: the host reads this to tell the owner about a long memory hold
  return { decision: "deny", row: "unknown", cap: null, rule: GOVERNOR_RULE, reason: holdReason(running, m) };
}
