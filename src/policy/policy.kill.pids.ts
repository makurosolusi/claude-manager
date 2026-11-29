// Process lookups for the kill floor (`policy.bash.kill`): protected pids from host state, and bounded `ps`/`pgrep`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hostPidPath, hostStatePath } from "../host/host.paths.ts";
import { isClaude } from "../machine/orphans.ts";
import { dashboardsDir } from "../server/dashboard.registry.ts";

/** `ps` lookups are bounded so a hung `ps` can't stall the hook; a timeout fails safe. */
export const KILL_PS_TIMEOUT_MS = 300;
/** Longest parent chain walked; a deeper (or cyclic) chain counts as "not found". */
const MAX_DEPTH = 64;
const PS_ENV = { PATH: "/usr/bin:/bin", LC_ALL: "C" };

const readOr = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback; // missing or broken state: the `ps` check below still sees Claude processes
  }
};

/** Host pid and manager record pids: never exempt from the kill floor, whoever started them; never throws. */
export function hostPids(): Set<number> {
  const out = new Set<number>();
  out.add(Number(readOr(() => readFileSync(hostPidPath(), "utf8").trim(), "")));
  const managers = readOr(() => (JSON.parse(readFileSync(hostStatePath(), "utf8")) as { managers?: { pid?: unknown }[] }).managers ?? [], []);
  for (const m of Array.isArray(managers) ? managers : []) if (typeof m?.pid === "number") out.add(m.pid);
  return out;
}

/** Dashboard registry pids (`run/dashboards/<pid>.json`); never throws. */
export function dashboardPids(): Set<number> {
  const out = new Set<number>();
  for (const name of readOr(() => readdirSync(dashboardsDir()), [] as string[])) if (/^\d+\.json$/.test(name)) out.add(Number.parseInt(name, 10));
  return out;
}

/**
 * The Claude Code session that started dashboard `pid` (its registry entry's `agentSession`): a string, null when the
 * entry names none (the owner started it, or the env had no session id), undefined when there is no readable entry.
 */
export function dashboardSession(pid: number): string | null | undefined {
  const e = readOr(() => JSON.parse(readFileSync(join(dashboardsDir(), `${pid}.json`), "utf8")) as { agentSession?: unknown }, null);
  if (!e || typeof e !== "object") return undefined;
  return typeof e.agentSession === "string" && e.agentSession ? e.agentSession : null;
}

/** Host pid, manager record pids and dashboard registry pids; never throws. */
export const protectedPids = (): Set<number> => new Set([...hostPids(), ...dashboardPids()]);

/** Every process: pid -> parent pid and command line. */
export type PsTree = Map<number, { ppid: number; command: string }>;
/**
 * One bounded `ps`: of `pids` only (`ps -p`, ~2 ms), or of every process (`ps -ax`, ~30 ms on a busy Mac, needed for the
 * ancestry). Null when `ps` failed or timed out.
 */
export type PsLookup = (pids?: number[]) => PsTree | null;

export const psLookup: PsLookup = (pids) => {
  const select = pids ? ["-p", pids.join(",")] : ["-ax"];
  const r = readOr(
    () => Bun.spawnSync(["ps", ...select, "-o", "pid=,ppid=,command="], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: PS_ENV }),
    null,
  );
  // `ps -p` exits 1 when a pid is gone and still prints the others; anything else (spawn error, timeout, signal) fails safe.
  if (!r || (r.exitCode !== 0 && !(pids && r.exitCode === 1))) return null;
  const out: PsTree = new Map();
  for (const line of r.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3]! });
  }
  return out;
};

/** Ancestors of `pid`, nearest first (bounded, stops at init or an unknown pid). */
function* ancestors(tree: PsTree, pid: number): Generator<number> {
  let p = tree.get(pid)?.ppid;
  for (let i = 0; p !== undefined && p > 1 && i < MAX_DEPTH; i++, p = tree.get(p)?.ppid) yield p;
}

/**
 * The Claude Code session the hook runs under: the nearest ancestor of `self` running `claude` (`isClaude`). Claude
 * Code spawns its hooks, so the hook's parent chain reaches the session's own process. Null when none is found.
 */
export function sessionPid(tree: PsTree, self: number): number | null {
  for (const p of ancestors(tree, self)) if (isClaude(tree.get(p)?.command ?? "")) return p;
  return null;
}

/**
 * Pids among `pids` this session started: `session` is an ancestor and the pid is no Claude Code process itself (a
 * nested `claude` is a session root of its own). The caller still keeps host and manager pids protected.
 */
export function ownDescendants(pids: number[], tree: PsTree, session: number): Set<number> {
  const own = new Set<number>();
  for (const pid of pids) {
    const cmd = tree.get(pid)?.command;
    if (pid === session || cmd === undefined || isClaude(cmd)) continue;
    for (const p of ancestors(tree, pid)) if (p === session) own.add(pid);
  }
  return own;
}

/** Pids whose process name matches `pattern` (case-insensitive), or null when `pgrep` failed or timed out. */
export type PgrepLookup = (pattern: string) => number[] | null;

export const pgrepLookup: PgrepLookup = (pattern) => {
  const r = readOr(
    () => Bun.spawnSync(["pgrep", "-i", "--", pattern], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: PS_ENV }),
    null,
  );
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null; // 1 = no match; anything else fails safe
  return r.stdout.toString().split("\n").filter((l) => /^\d+$/.test(l.trim())).map(Number);
};
