import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { availableMemory } from "../storage/machine.memory.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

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

/** The plain reason a launch is held. */
export function holdReason(running: number, m: MachineLoad): string {
  const gb = (m.availableBytes / 1024 ** 3).toFixed(1);
  return `Holding this worker: ${running} running, the machine has ${gb} GB available and load ${m.load1.toFixed(1)} (cap ${workerCap(m)}). Wait for one to finish.`;
}

const readMachine = (): MachineLoad => ({ availableBytes: availableMemory(), load1: loadavg()[0] ?? 0, cores: cpus().length || 1 });

/** `host/workers/<managerId>.running.json` (written by src/host/workers.running.ts): `{ running: number[] }`, last-seen times in ms. */
export const runningFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.running.json`);

/** How many workers in the manager's running file were seen within `RUNNING_FRESH_MS`; 0 when the file is missing or not ours. */
function runningWorkers(managerId: string, now: number): number {
  let text: string;
  try {
    text = readFileSync(runningFilePath(managerId), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err; // the hook goes on without the governor
  }
  const running = (JSON.parse(text) as { running?: unknown } | null)?.running;
  return Array.isArray(running) ? running.filter((t) => typeof t === "number" && now - t < RUNNING_FRESH_MS).length : 0;
}

/** The denial for a manager's Agent launch when too many workers run for this machine, or null. `machine` is a test seam. */
export function governorResult(input: HookInput, env: Record<string, string | undefined>, now = Date.now(), machine: () => MachineLoad = readMachine): PolicyResult | null {
  if ((input.tool_name !== "Agent" && input.tool_name !== "Task") || (input.agent_id !== undefined && input.agent_id !== null)) return null;
  const managerId = env[HOST_SESSION_ENV] || input.session_id;
  if (typeof managerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(managerId)) return null;
  let running: number;
  try {
    running = runningWorkers(managerId, now);
  } catch (err) {
    // Fail open: a file we cannot read must never block a launch. Name only, the message can quote the file.
    process.stderr.write(`claude-manager hook: worker governor allowed the launch, running file unreadable (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return null;
  }
  if (!running) return null;
  const m = machine();
  if (running < workerCap(m)) return null;
  return { decision: "deny", row: "unknown", cap: null, rule: GOVERNOR_RULE, reason: holdReason(running, m) };
}
