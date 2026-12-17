import { readdirSync, readFileSync } from "node:fs";

/**
 * Pid lookups (command line, start time, process list) that work without `ps`: minimal Debian/Ubuntu images ship no
 * procps. Where `ps` exists it is used exactly as before; on Linux without it /proc is read. Only ever by pid: nothing
 * here finds a process by name.
 */

/** Seams for tests: the platform, whether `ps` is installed, and file / directory reads. A read gives null when the file is gone. */
export interface ProcEnv {
  platform: string;
  hasPs: () => boolean;
  read: (path: string) => string | null;
  readDir: (path: string) => string[];
  /** Runs `ps` with `env` (undefined = the caller's own); a test records it instead. */
  runPs?: (args: string[], env: Record<string, string | undefined> | undefined) => { code: number; out: string };
}

/** Linux's USER_HZ: /proc/<pid>/stat counts start time in 1/100 s since boot on every mainstream build. */
const CLOCK_TICKS_PER_SEC = 100;
/** `ps` with a fixed locale and zone, so `lstart` reads the same on every host whatever the owner's settings. */
const PS_ENV = { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const realProcEnv: ProcEnv = {
  platform: process.platform,
  hasPs: () => Bun.which("ps") !== null,
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ESRCH") return null; // the process is gone
      throw new Error(`cannot read ${path}: ${(err as Error).message}`);
    }
  },
  readDir: (path) => readdirSync(path),
};

function runPs(env: ProcEnv, args: string[], psEnv: Record<string, string | undefined> | undefined): { code: number; out: string } {
  if (env.runPs) return env.runPs(args, psEnv);
  const r = Bun.spawnSync(["ps", ...args], { stdout: "pipe", stderr: "ignore", ...(psEnv ? { env: psEnv } : {}) });
  return { code: r.exitCode, out: r.stdout.toString() };
}

/** True on Linux when `ps` is not installed, so /proc is the only source. Never true elsewhere. */
export function psMissing(env: ProcEnv = realProcEnv): boolean {
  return env.platform === "linux" && !env.hasPs();
}

/** `ps -o lstart` text in the C locale and UTC ("Mon Dec 14 10:00:00 2026") as ms; null for anything else (another locale). */
export function parseLstart(text: string): number | null {
  const m = /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  return m && month >= 0 ? Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) : null;
}

/** Fields of /proc/<pid>/stat after the "(comm)" name (which may hold spaces and parens): [state, ppid, ...], field 3 onward. */
function statFields(text: string): string[] | null {
  const end = text.lastIndexOf(")");
  return end < 0 ? null : text.slice(end + 1).trim().split(/\s+/);
}

/** argv of `pid` from /proc/<pid>/cmdline (NUL separated), joined by spaces; null when gone or empty (kernel thread). */
function procCommand(pid: number, env: ProcEnv): string | null {
  const raw = env.read(`/proc/${pid}/cmdline`);
  const text = raw?.replace(/\0+$/, "").replaceAll("\0", " ").trim();
  return text ? text : null;
}

/** The command line of `pid`, or null when it is not running. Uses `ps -o command=`, or /proc/<pid>/cmdline on Linux without `ps`. */
export function processCommandOf(pid: number, env: ProcEnv = realProcEnv): string | null {
  if (psMissing(env)) return procCommand(pid, env);
  const r = runPs(env, ["-o", "command=", "-p", String(pid)], undefined); // the caller's own environment, as before: only `lstart` needs the fixed locale
  const text = r.out.trim();
  return r.code === 0 && text ? text : null;
}

/** Start time of `pid` (ms, 1 s resolution), or null when it is gone or unreadable. `ps -o lstart=`, or /proc stat + boot time without `ps`. */
export function processStartOf(pid: number, env: ProcEnv = realProcEnv): number | null {
  if (!psMissing(env)) {
    const r = runPs(env, ["-o", "lstart=", "-p", String(pid)], PS_ENV);
    return r.code === 0 ? parseLstart(r.out) : null;
  }
  const stat = env.read(`/proc/${pid}/stat`);
  const ticks = Number(statFields(stat ?? "")?.[19]);
  const boot = Number(/^btime\s+(\d+)/m.exec(env.read("/proc/stat") ?? "")?.[1]);
  if (!Number.isFinite(ticks) || !Number.isFinite(boot) || !boot) return null;
  return (boot + Math.floor(ticks / CLOCK_TICKS_PER_SEC)) * 1000;
}

/** `pid ppid command` of every process from /proc (Linux without `ps`); processes that vanish while listing are skipped. */
export function procListing(env: ProcEnv = realProcEnv): { pid: number; ppid: number; command: string }[] {
  const out: { pid: number; ppid: number; command: string }[] = [];
  for (const name of env.readDir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    const ppid = Number(statFields(env.read(`/proc/${pid}/stat`) ?? "")?.[1]);
    const command = procCommand(pid, env);
    if (Number.isFinite(ppid) && command) out.push({ pid, ppid, command });
  }
  return out;
}
