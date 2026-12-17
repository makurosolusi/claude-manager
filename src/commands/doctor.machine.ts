import { existsSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { inContainer, isHeadless } from "../machine/machine.headless.ts";
import { workerCap, type MachineLoad } from "../policy/worker.governor.ts";
import { availableMemory } from "../storage/machine.memory.ts";
import type { DoctorCheck } from "./doctor.types.ts";

const GIB = 1024 ** 3;
/** Under this much RAM, Chrome and a worker together are likely to be killed by the kernel. */
export const LOW_RAM_BYTES = 2 * GIB;
/** Under this much RAM, a machine with no swap has no room for a memory spike. */
export const NEEDS_SWAP_BYTES = 4 * GIB;
const SWAP_RECIPE = "sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile";

/** Seams for tests; defaults read this machine. */
export interface ServerDeps {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  /** Text of /proc/meminfo, or null when unreadable. */
  meminfo?: () => string | null;
  /** Effective user id; null where there is none. */
  uid?: () => number | null;
  load?: () => MachineLoad;
}

const readMeminfo = (): string | null => {
  try {
    return readFileSync("/proc/meminfo", "utf8");
  } catch {
    return null; // not Linux-like or /proc hidden: the RAM and swap rows are skipped
  }
};

/** Bytes of a `/proc/meminfo` field such as MemTotal (the file says kB), or null when it is missing. */
export function meminfoBytes(text: string, field: string): number | null {
  const m = new RegExp(`^${field}:\\s+(\\d+)\\s*kB`, "m").exec(text);
  return m ? Number(m[1]) * 1024 : null;
}

const gib = (bytes: number) => (bytes / GIB).toFixed(1);

/** What kind of machine this is: headless, over ssh, in a container. */
function kindLine(env: NonNullable<ServerDeps["env"]>, exists: (p: string) => boolean, headless: boolean): DoctorCheck {
  const kinds = [headless ? "headless" : "", env.SSH_CONNECTION || env.SSH_TTY ? "ssh session" : "", inContainer(env, exists) ? "container" : ""].filter(Boolean);
  return { ok: true, label: kinds.length ? `Linux server: ${kinds.join(", ")}` : "Linux with a desktop session" };
}

/** The Server section: Linux only (empty elsewhere). Kind, RAM, swap, root and how many workers fit now. */
export function checkServer(deps: ServerDeps = {}): DoctorCheck[] {
  const platform = deps.platform ?? process.platform;
  if (platform !== "linux") return [];
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const checks = [kindLine(env, exists, isHeadless(platform, env))];
  const info = (deps.meminfo ?? readMeminfo)();
  const ram = info === null ? null : meminfoBytes(info, "MemTotal");
  const swap = info === null ? null : meminfoBytes(info, "SwapTotal");
  if (ram !== null) {
    if (ram < LOW_RAM_BYTES) checks.push({ ok: "warn", label: `RAM is ${gib(ram)} GiB, under ${gib(LOW_RAM_BYTES)}: Chrome and workers may be killed for memory. Fix: use a machine with at least 2 GiB, or run one worker at a time` });
    else checks.push({ ok: true, label: `RAM ${gib(ram)} GiB` });
    if (swap === 0 && ram < NEEDS_SWAP_BYTES) checks.push({ ok: "warn", label: `no swap and under ${gib(NEEDS_SWAP_BYTES)} GiB of RAM: a memory spike kills a process. Fix: add 2 GiB of swap (needs sudo): ${SWAP_RECIPE}` });
    else if (swap !== null) checks.push({ ok: true, label: swap === 0 ? "no swap (enough RAM without it)" : `swap ${gib(swap)} GiB` });
  }
  const uid = (deps.uid ?? (() => process.geteuid?.() ?? null))();
  if (uid === 0) checks.push({ ok: "warn", label: "running as root: agents then have full control of this machine. Fix: create a normal user and use this tool from that account" });
  const load = (deps.load ?? (() => ({ availableBytes: availableMemory(), load1: loadavg()[0] ?? 0, cores: cpus().length || 1 })))();
  checks.push({ ok: true, label: `worker cap now: ${workerCap(load)} at once (${gib(load.availableBytes)} GiB available, load ${load.load1.toFixed(1)}, ${load.cores} cores)` });
  return checks;
}
