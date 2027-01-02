// GET /api/machine/now: how busy the machine is, how many helpers fit and who uses it most (docs/plans/machine-card-t2783.md).
// Cheap on purpose, the card polls it: no `top`, one `ps` per 15 s, and the helper limit is the governor's own.
import { basename } from "node:path";
import { safeStat } from "../host/fs.safe.ts";
import { macPart } from "../machine/mac.parts.ts";
import { scanProcesses } from "../machine/process.context.ts";
import { listPsRows, type PsRow, type RowsResult } from "../machine/process.scan.ts";
import { getSystem } from "../machine/system.stats.ts";
import { availableMemory, memoryPressure } from "../storage/machine.memory.ts";
import { capLimit, workerCap, WORKERS_MAX, type MachineLoad } from "../policy/worker.governor.ts";
import { HOLD_EPISODE_GAP_MS, readHeld } from "../policy/worker.held.ts";
import { CHAT_ID, countRunning, runningIds } from "../policy/worker.running.ts";
import { KILLABLE, type MachineNow, type ProcRow, type SystemView, type Who } from "./machine.types.ts";
import { isPrivacy } from "./privacy.state.ts";

/** The process list is reused this long. */
export const PROCS_CACHE_MS = 15_000;
const TOP = 3;
/** How many spaces a program's path may hold ("Google Chrome Helper (Renderer).app" holds several). */
const MAX_PATH_WORDS = 24;

export interface NowDeps {
  system?: () => Promise<SystemView>;
  /** Every user's processes. */
  rows?: () => Promise<RowsResult>;
  /** The classes of this user's processes, as the Machine page knows them. */
  classify?: (rows: PsRow[]) => Promise<ProcRow[]>;
  isFile?: IsFile;
  now?: () => number;
  /** The governor's own memory readings, used off macOS. */
  memory?: () => GovernorMemory;
}

type GovernorMemory = Pick<MachineLoad, "availableBytes" | "pressure">;
const governorMemory = (): GovernorMemory => ({ availableBytes: availableMemory(), pressure: memoryPressure() });

type IsFile = (path: string) => Promise<boolean>;

/** False also when not there or not ours to look at: then it is not the program's path. */
const isFileAt: IsFile = async (path) => {
  const stat = await safeStat(path);
  return stat.ok && stat.value.kind === "file";
};

/** The program's path out of a `ps` command line: a path with spaces is taken only as far as the first prefix that is a file. */
async function programPath(command: string, isFile: IsFile): Promise<string> {
  // `ps` shows a process that is ending as "(name)": the name may hold spaces.
  const ending = /^\((.*)\)$/.exec(command)?.[1];
  if (ending !== undefined) return ending;
  const words = command.split(" ");
  if (command.startsWith("/")) {
    for (let i = 1; i <= Math.min(words.length, MAX_PATH_WORDS); i++) {
      const prefix = words.slice(0, i).join(" ");
      if (await isFile(prefix)) return prefix;
    }
  }
  return words[0]!;
}

/** The program's own name out of a `ps` command line: its outermost `.app`, else its file name. Never an argument. */
export async function programName(command: string, isFile: IsFile = isFileAt): Promise<string> {
  return nameOfPath(await programPath(command, isFile));
}

function nameOfPath(path: string): string {
  const app = /\/([^/]+)\.app\//.exec(path)?.[1];
  if (app) return app;
  const kernel = /^\[([^/\]]+)/.exec(path)?.[1];
  // "-zsh" is a login shell, "sshd:" a process that renamed itself.
  // A "(" stays when `ps` cut the name before its closing bracket.
  return kernel ?? basename(path).replace(/^[-(]|:$/g, "");
}

type Group = Extract<Who, { group: string }>["group"];

/** The page's groups (`groupProcs`, `memoryShares`); null for a zombie, which uses nothing. */
function groupOf(p: ProcRow): Group | null {
  if (p.killable && KILLABLE.includes(p.cls)) return p.cls === "claude-detached" ? "sessions" : "self";
  if (p.cls === "zombie") return null;
  if (p.cls === "interactive") return "sessions";
  return p.cls === "manager" || p.cls === "manager-child" ? "managers" : "self";
}

interface Usage { who: Who; cpu: number; rssKb: number }

/** Sums `ps` by who. A process the scan does not know, below a manager, is the managers' (its tests and builds). */
async function sumByWho(rows: readonly PsRow[], classed: readonly ProcRow[], isFile: IsFile): Promise<Usage[]> {
  const known = new Map(classed.map((p) => [p.pid, p]));
  const parents = new Map(rows.map((r) => [r.pid, r.ppid]));
  const belowManager = (pid: number) => {
    const seen = new Set<number>();
    for (let at = parents.get(pid); at !== undefined && !seen.has(at); at = parents.get(at)) {
      seen.add(at);
      const p = known.get(at);
      if (p && groupOf(p) === "managers") return true;
    }
    return false;
  };
  const programs = new Map<string, Who>();
  // Commands that differ only in their arguments share their path: each is looked at once per reading.
  const looked = new Map<string, Promise<boolean>>();
  const isFileOnce: IsFile = (path) => looked.get(path) ?? looked.set(path, isFile(path)).get(path)!;
  const programOf = async (command: string): Promise<Who> => {
    const path = await programPath(command, isFileOnce);
    const mac = macPart(path);
    if (mac) return { mac };
    const name = nameOfPath(path);
    // The group "self" is shown as "claude-manager", so a program of that name is the same entry.
    return name.toLowerCase() === "claude-manager" ? { group: "self" } : { name };
  };
  const whoOf = async (command: string) => programs.get(command) ?? programs.set(command, await programOf(command)).get(command)!;
  const sums = new Map<string, Usage>();
  for (const row of rows) {
    // The listing itself, which would otherwise lead its own answer.
    if (row.ppid === process.pid && row.command.startsWith("ps -")) continue;
    const own = known.get(row.pid);
    const group = own ? groupOf(own) : belowManager(row.pid) ? "managers" : undefined;
    if (group === null) continue;
    const who: Who = group ? { group } : await whoOf(row.command);
    if ("name" in who && !who.name) continue;
    const key = "group" in who ? `group:${who.group}` : "mac" in who ? `mac:${who.mac}` : `name:${who.name}`;
    const sum = sums.get(key) ?? sums.set(key, { who, cpu: 0, rssKb: 0 }).get(key)!;
    sum.cpu += row.cpu;
    sum.rssKb += row.rssKb;
  }
  return [...sums.values()];
}

/** `ps` counts one core as 100, so the share of the whole processor is that over the cores; under 1% is left out. */
function topOf(usage: readonly Usage[], cores: number): NonNullable<MachineNow["top"]> {
  return {
    cpu: usage.map((u) => ({ who: u.who, pct: Math.round(u.cpu / cores) })).filter((u) => u.pct >= 1).sort((a, b) => b.pct - a.pct).slice(0, TOP),
    memory: usage.filter((u) => u.rssKb > 0).sort((a, b) => b.rssKb - a.rssKb).slice(0, TOP).map((u) => ({ who: u.who })),
  };
}

function heldOf(id: string, now: number): MachineNow["helpers"]["held"] {
  try {
    const m = readHeld(id);
    return m && now - m.last <= HOLD_EPISODE_GAP_MS ? { at: new Date(m.last).toISOString(), by: m.memoryBound ? "memory" : "processor" } : null;
  } catch (err) {
    console.warn(`machine: held marker of ${id} not read: ${(err as Error).name}`);
    return null;
  }
}

function helpersOf(sys: SystemView, chat: string | null, now: number, memory: () => GovernorMemory): MachineNow["helpers"] {
  // Off macOS the governor reads memory its own way (free memory, no PSI), and the limit explained must be its limit.
  // On macOS nothing may be blamed on a number that was not read: unread memory counts as plenty.
  const mem = sys.platform === "darwin" ? { availableBytes: sys.mem.availableBytes ?? Number.POSITIVE_INFINITY, pressure: sys.mem.pressure } : memory();
  const id = chat && CHAT_ID.test(chat) ? chat : null;
  const here = id ? countRunning(id, now) : 0;
  const load: MachineLoad = { ...mem, load1: sys.load[0], cores: sys.cpus || 1, cpuPct: sys.cpuPct, running: here };
  const elsewhere = runningIds().filter((other) => other !== id).reduce((sum, other) => sum + countRunning(other, now), 0);
  return { fit: workerCap(load), most: WORKERS_MAX, limit: capLimit(load), here, elsewhere, held: id ? heldOf(id, now) : null };
}

/** The read behind the route; the process list is cached, and one in flight is shared. */
export function createMachineNow({
  system = () => getSystem(), rows = () => listPsRows({ uid: null }), classify = (list) => scanProcesses({ rows: async () => list }), isFile = isFileAt, now = Date.now, memory = governorMemory,
}: NowDeps = {}): (chat: string | null) => Promise<MachineNow> {
  let cached: { at: number; usage: Promise<Usage[] | null> } | undefined;
  const readUsage = async (): Promise<Usage[] | null> => {
    try {
      const listed = await rows();
      if (!listed.supported || listed.error) {
        if (listed.error) console.warn(`machine: ${listed.error}`);
        return null;
      }
      const uid = process.getuid?.();
      return await sumByWho(listed.rows, await classify(listed.rows.filter((r) => uid === undefined || r.uid === uid)), isFile);
    } catch (err) {
      console.warn(`machine: who uses the machine not read: ${(err as Error).message}`);
      return null;
    }
  };
  const usage = () => {
    const t = now();
    if (!cached || t - cached.at >= PROCS_CACHE_MS || t < cached.at) cached = { at: t, usage: readUsage() };
    return cached.usage;
  };
  return async (chat) => {
    const [sys, used] = await Promise.all([system(), isPrivacy() ? null : usage()]);
    return { system: sys, helpers: helpersOf(sys, chat, now(), memory), top: used ? topOf(used, sys.cpus || 1) : null };
  };
}

export const machineNow = createMachineNow();
