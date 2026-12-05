// The Windows process table (there is no `ps`): pid, parent pid and command line from Win32_Process, as JSON.

export interface WinProc { pid: number; ppid: number; command: string }
/** Runs argv and returns its exit code and output; injectable so tests run anywhere. */
export type WinProcRun = (argv: string[]) => { exitCode: number | null; stdout: string; stderr: string };

/** PowerShell starts slowly on a cold machine; past this the listing is a failure. */
export const WIN_PROC_TIMEOUT_MS = 15_000;

/** argv listing every process, or only `pid`. The pid is a validated integer, so it is safe inside the script. */
export function winProcArgv(pid?: number): string[] {
  if (pid !== undefined && !(Number.isInteger(pid) && pid > 0)) throw new Error(`process list: invalid pid ${pid}`);
  const filter = pid === undefined ? "" : ` -Filter 'ProcessId=${pid}'`;
  const script = `Get-CimInstance Win32_Process${filter} | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
  return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script];
}

/** Parses ConvertTo-Json output: an array, a single object (one match), or nothing (no match). A null command line reads as "". */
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
    const r = o as { ProcessId?: unknown; ParentProcessId?: unknown; CommandLine?: unknown } | null;
    if (!r || typeof r.ProcessId !== "number") return [];
    return [{ pid: r.ProcessId, ppid: typeof r.ParentProcessId === "number" ? r.ParentProcessId : 0, command: typeof r.CommandLine === "string" ? r.CommandLine : "" }];
  });
}

const runSync: WinProcRun = (argv) => {
  const r = Bun.spawnSync(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: WIN_PROC_TIMEOUT_MS });
  return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

/** Every process (or only `pid`). Throws with the cause when PowerShell fails, so a caller never acts on a guess. */
export function listWinProcs(pid?: number, run: WinProcRun = runSync): WinProc[] {
  const r = run(winProcArgv(pid));
  if (r.exitCode !== 0) throw new Error(`process list: Get-CimInstance Win32_Process exited ${r.exitCode}: ${r.stderr.trim().slice(0, 300)}`);
  return parseWinProcs(r.stdout);
}

/** `pid`'s parent and command line, or null when it is not running. Throws when the listing fails. */
export const winProcess = (pid: number, run?: WinProcRun): WinProc | null => listWinProcs(pid, run).find((p) => p.pid === pid) ?? null;
