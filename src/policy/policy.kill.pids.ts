// Process lookups for the kill floor (`policy.bash.kill`): protected pids from host state, and bounded `ps`/`pgrep`.
import { readdirSync, readFileSync } from "node:fs";
import { hostPidPath, hostStatePath } from "../host/host.paths.ts";
import { dashboardsDir } from "../server/dashboard.registry.ts";

/** `ps` lookups are bounded so a hung `ps` can't stall the hook; a timeout fails safe. */
export const KILL_PS_TIMEOUT_MS = 300;

const readOr = <T>(read: () => T, fallback: T): T => {
  try {
    return read();
  } catch {
    return fallback; // missing or broken state: the `ps` check below still sees Claude processes
  }
};

/** Host pid, manager record pids and dashboard registry pids; never throws. */
export function protectedPids(): Set<number> {
  const out = new Set<number>();
  out.add(Number(readOr(() => readFileSync(hostPidPath(), "utf8").trim(), "")));
  const managers = readOr(() => (JSON.parse(readFileSync(hostStatePath(), "utf8")) as { managers?: { pid?: unknown }[] }).managers ?? [], []);
  for (const m of Array.isArray(managers) ? managers : []) if (typeof m?.pid === "number") out.add(m.pid);
  for (const name of readOr(() => readdirSync(dashboardsDir()), [] as string[])) if (/^\d+\.json$/.test(name)) out.add(Number.parseInt(name, 10));
  return out;
}

/** Commands of `pids` (pid -> command line), or null when `ps` failed or timed out. */
export type PsLookup = (pids: number[]) => Map<number, string> | null;

export const psLookup: PsLookup = (pids) => {
  const r = readOr(
    () => Bun.spawnSync(["ps", "-o", "pid=,command=", "-p", pids.join(",")], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }),
    null,
  );
  // `ps -p` exits 1 when a pid is gone and still prints the others; anything else (spawn error, timeout, signal) fails safe.
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null;
  const out = new Map<number, string>();
  for (const line of r.stdout.toString().split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
};

/** Pids whose process name matches `pattern` (case-insensitive), or null when `pgrep` failed or timed out. */
export type PgrepLookup = (pattern: string) => number[] | null;

export const pgrepLookup: PgrepLookup = (pattern) => {
  const r = readOr(
    () => Bun.spawnSync(["pgrep", "-i", "--", pattern], { stdout: "pipe", stderr: "ignore", timeout: KILL_PS_TIMEOUT_MS, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }),
    null,
  );
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null; // 1 = no match; anything else fails safe
  return r.stdout.toString().split("\n").filter((l) => /^\d+$/.test(l.trim())).map(Number);
};
