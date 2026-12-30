// The Windows process table (there is no `ps`): pid, parent pid, command line and creation time from Win32_Process, as
// JSON. One PowerShell run lists every process; a listing is shared for WIN_PROC_CACHE_MS, so a tick or check that asks
// about several pids starts PowerShell once.
import { windowsPowerShellEnv } from "./powershell.env.ts";

/** `createdMs` is the creation time in epoch ms, null when Windows did not report it. */
export interface WinProc { pid: number; ppid: number; command: string; createdMs: number | null }
/** Runs argv and returns its exit code and output; injectable so tests run anywhere. */
export type WinProcRun = (argv: string[]) => { exitCode: number | null; stdout: string; stderr: string };

/** PowerShell starts slowly on a cold machine; past this the listing is a failure. */
export const WIN_PROC_TIMEOUT_MS = 15_000;
/** A listing answers every question asked within this long. */
export const WIN_PROC_CACHE_MS = 2000;

// The creation time is converted to epoch ms in PowerShell: Windows PowerShell 5.1 and 7 serialise DateTime differently.
const SCRIPT = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,"
  + "@{n='Created';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }}}"
  + " | ConvertTo-Json -Compress";
/** argv listing every process. */
export const WIN_PROC_ARGV: readonly string[] = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", SCRIPT];

/** Parses ConvertTo-Json output: an array, a single object, or nothing. A null command line reads as "". */
export function parseWinProcs(json: string): WinProc[] {
  const text = json.trim();
  if (!text) return [];
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (err) {
    throw new Error(`process list: Win32_Process output is not JSON: ${(err as Error).message}`, { cause: err });
  }
  return (Array.isArray(v) ? v : [v]).flatMap((o) => {
    const r = o as { ProcessId?: unknown; ParentProcessId?: unknown; CommandLine?: unknown; Created?: unknown } | null;
    if (!r || typeof r.ProcessId !== "number") return [];
    return [{
      pid: r.ProcessId,
      ppid: typeof r.ParentProcessId === "number" ? r.ParentProcessId : 0,
      command: typeof r.CommandLine === "string" ? r.CommandLine : "",
      createdMs: typeof r.Created === "number" ? r.Created : null,
    }];
  });
}

const runSync: WinProcRun = (argv) => {
  const r = Bun.spawnSync(argv, { env: windowsPowerShellEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: WIN_PROC_TIMEOUT_MS });
  return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

/** Every process, freshly listed. Throws with the cause when PowerShell fails, so a caller never acts on a guess. */
export function listWinProcs(run: WinProcRun = runSync): WinProc[] {
  const r = run([...WIN_PROC_ARGV]);
  if (r.exitCode !== 0) throw new Error(`process list: Get-CimInstance Win32_Process exited ${r.exitCode}: ${r.stderr.trim().slice(0, 300)}`);
  return parseWinProcs(r.stdout);
}

let cache: { at: number; procs: WinProc[] } | null = null;
/** Forgets the shared listing (tests). */
export const resetWinProcCache = (): void => void (cache = null);

/**
 * Every process, from a listing at most WIN_PROC_CACHE_MS old; `fresh` lists again (a decision that deletes or kills
 * on "not running" must not trust an older listing). Throws when the listing fails; a failure is not cached.
 */
export function winProcs(o: { fresh?: boolean; run?: WinProcRun; now?: number } = {}): WinProc[] {
  const now = o.now ?? Date.now();
  if (!o.fresh && cache && now - cache.at < WIN_PROC_CACHE_MS) return cache.procs;
  const procs = listWinProcs(o.run);
  cache = { at: now, procs };
  return procs;
}

/** `pid`'s row, or null when it is not running. Throws when the listing fails. */
export const winProcess = (pid: number, o: { fresh?: boolean; run?: WinProcRun } = {}): WinProc | null => winProcs(o).find((p) => p.pid === pid) ?? null;
