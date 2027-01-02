import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { cpuShareSync } from "../machine/cpu.share.ts";
import type { HelperLimit, Pressure } from "../server/machine.types.ts";
import { saverOn } from "../supervise/token.state.ts";
import { availableMemory, memoryPressure } from "../storage/machine.memory.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";
import { noteHold } from "./worker.held.ts";

// PreToolUse on a manager's Agent|Task launch: hold the launch when this manager already runs as many workers as the
// machine can carry. Hook fast path: one small file read; memory and load are read only when a worker already runs, and
// the memory reading is cached on disk for 30 s (machine.memory.ts), so no process is spawned per call.
// The limit counts memory, the load queue and really idle cores; their use is measured only when the load would hold a launch.

/** Most workers one manager runs at once, however big the machine. */
export const WORKERS_MAX = 4;
/** Bytes of available memory each running worker is assumed to need. Measured on an 8 GB iMac: workers run inside the manager's own process (about 196 MB in all), so a worker adds little; its cost is the short-lived test runs it spawns (bun test, 200-400 MB). */
export const BYTES_PER_WORKER = 400 * 1024 ** 2;
/** Below this much available memory the machine is truly short: one worker at most, whatever the pressure level says. */
export const LOW_MEMORY_BYTES = 300 * 1024 ** 2;
/** Load per CPU the machine may carry before workers are held back. */
export const LOAD_PER_CPU = 1.5;
/** A "running" worker whose last event or heartbeat is older than this is not counted: stale data never blocks work. */
export const RUNNING_FRESH_MS = 10 * 60_000;
export const GOVERNOR_RULE = "worker:governor";

/** `pressure` is the OS memory-pressure level; absent or "unknown" it brakes nothing (the available bytes still do). */
export interface MachineLoad {
  availableBytes: number; load1: number; cores: number; pressure?: Pressure;
  /** Real use of all cores, 0-100; absent or null = not read. */
  cpuPct?: number | null;
  /** This manager's helpers that already run; their use is inside `cpuPct`. */
  running?: number;
}

/** True when memory is truly short: critical pressure, or less than `LOW_MEMORY_BYTES` available. Only then is the cap 1. */
export const memoryShort = (m: MachineLoad): boolean => m.pressure === "critical" || m.availableBytes < LOW_MEMORY_BYTES;

/** How many workers the processor carries: the room in the load queue, or (when read) the running ones plus one per idle core, if that is more. */
export function byProcessor(m: MachineLoad): number {
  const queue = Math.floor(m.cores * LOAD_PER_CPU - m.load1);
  if (m.cpuPct === undefined || m.cpuPct === null) return queue;
  return Math.max(queue, (m.running ?? 0) + Math.floor((m.cores * (100 - m.cpuPct)) / 100));
}

/** How many workers the machine can run: 1 when memory is short; else min(4, 1 per 400 MB available, `byProcessor`), never below 1. */
export function workerCap(m: MachineLoad): number {
  if (memoryShort(m)) return 1;
  const byMemory = Math.floor(m.availableBytes / BYTES_PER_WORKER);
  return Math.max(1, Math.min(WORKERS_MAX, byMemory, byProcessor(m)));
}

/** True when memory alone sets the cap: memory is short, or strictly below both the processor term and the hard maximum, so freeing memory would let more workers run. */
export function memoryBound(m: MachineLoad): boolean {
  if (memoryShort(m)) return true;
  const byMemory = Math.floor(m.availableBytes / BYTES_PER_WORKER);
  return byMemory < byProcessor(m) && byMemory < WORKERS_MAX;
}

/** What sets the cap, for a screen that names it. */
export function capLimit(m: MachineLoad): HelperLimit {
  if (memoryShort(m)) return "memory-short";
  if (workerCap(m) === WORKERS_MAX) return "most";
  return memoryBound(m) ? "memory" : "processor";
}

const FREE_MEMORY_HINT = " The owner can free memory on the dashboard: Machine › Apps using memory.";

/** The plain reason a launch is held: the real numbers, and which limit set the cap. */
export function holdReason(running: number, m: MachineLoad): string {
  const mb = Math.round(m.availableBytes / 1024 ** 2);
  const pressure = m.pressure ?? "unknown";
  const read = m.cpuPct !== undefined && m.cpuPct !== null;
  const why = memoryShort(m)
    ? `memory is short (${pressure === "critical" ? "critical pressure" : `under ${LOW_MEMORY_BYTES / 1024 ** 2} MB available`})`
    : memoryBound(m) ? `memory allows ${Math.floor(m.availableBytes / BYTES_PER_WORKER)} (${BYTES_PER_WORKER / 1024 ** 2} MB each)` : `${read ? "the processor" : "load"} allows ${byProcessor(m)}`;
  const busy = read && !memoryBound(m) ? `, processor ${m.cpuPct}% busy` : "";
  return `Holding this worker: ${running} running, the machine has ${mb} MB available, memory pressure ${pressure} and load ${m.load1.toFixed(1)} on ${m.cores} cores${busy} (cap ${workerCap(m)}: ${why}). Wait for one to finish.${memoryBound(m) ? FREE_MEMORY_HINT : ""}`;
}

const readMachine = (): MachineLoad => ({ availableBytes: availableMemory(), pressure: memoryPressure(), load1: loadavg()[0] ?? 0, cores: cpus().length || 1 });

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

/** Roles whose work the default model does well: opus for them needs a reason in the brief. */
const REASON_ROLES: ReadonlySet<unknown> = new Set(["coder", "tester", "writer", "debugger"]);
/** A line of its own, with at least 15 characters of reason. */
const WHY_OPUS_RE = /^[ \t]*Why opus:[ \t]*\S.{13,}\S/m;
export const OPUS_REASON = 'claude-manager: opus costs several times more. Leave the model out (sonnet), or add a line "Why opus: <reason>" to the brief.';

/** While the token watch holds a project (supervise/token.state.ts), only these run on opus without a reason. */
const SAVER_FREE_ROLES: ReadonlySet<unknown> = new Set(["architect", "reviewer", "critic"]);
export const SAVER_REASON = 'claude-manager: this project used far more tokens than usual today. Leave the model out (sonnet), or add a line "Why opus: <reason>" to the brief.';

/** True when the token watch holds `cwd` today. Fails open: a file we cannot read must never block a launch. */
function saving(cwd: unknown, now: number): boolean {
  try {
    return typeof cwd === "string" && saverOn(cwd, now);
  } catch (err) {
    process.stderr.write(`claude-manager hook: worker governor skipped the token watch: ${(err as Error).message}\n`);
    return false;
  }
}

/** The denial for a helper asked to run on opus with no reason, or null. */
function opusResult(input: HookInput, now: number): PolicyResult | null {
  const ti = (input.tool_input ?? {}) as { model?: unknown; subagent_type?: unknown; prompt?: unknown };
  if (ti.model !== "opus" || WHY_OPUS_RE.test(String(ti.prompt ?? ""))) return null;
  let reason: string;
  if (REASON_ROLES.has(ti.subagent_type)) reason = OPUS_REASON;
  else if (!SAVER_FREE_ROLES.has(ti.subagent_type) && saving(input.cwd, now)) reason = SAVER_REASON;
  else return null;
  return { decision: "deny", row: "unknown", cap: null, rule: "worker:opus", reason };
}

/** `m` with the processor's real use; `m` unchanged when it cannot be measured. */
function withCpu(m: MachineLoad, cpu: () => number | null): MachineLoad {
  try {
    return { ...m, cpuPct: cpu() };
  } catch (err) {
    process.stderr.write(`claude-manager hook: worker governor went by the load alone, processor use not measured: ${(err as Error).message}\n`);
    return m;
  }
}

/** The denial for an Agent launch: opus with no reason, or (a manager's) too many workers for this machine; else null. `machine` and `cpu` are test seams. */
export function governorResult(input: HookInput, env: Record<string, string | undefined>, now = Date.now(), machine: () => MachineLoad = readMachine, cpu: () => number | null = cpuShareSync): PolicyResult | null {
  if (input.tool_name !== "Agent" && input.tool_name !== "Task") return null;
  const opus = opusResult(input, now);
  if (opus) return opus;
  if (input.agent_id !== undefined && input.agent_id !== null) return null;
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
  let m: MachineLoad = { ...machine(), running };
  // Measuring takes 300 ms, so only a launch the load would hold pays for it.
  if (running >= workerCap(m) && capLimit(m) === "processor") m = withCpu(m, cpu);
  if (running < workerCap(m)) return null; // a short-memory cap is 1, so even the second launch is held
  noteHold(managerId, now, m.availableBytes, memoryBound(m)); // never throws: the host reads this to tell the owner about a long memory hold
  return { decision: "deny", row: "unknown", cap: null, rule: GOVERNOR_RULE, reason: holdReason(running, m) };
}
