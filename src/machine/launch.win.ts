import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { windowsPowerShellEnv } from "./powershell.env.ts";
import { taskkillArgv } from "./process.group.ts";

// Starts a long-lived program (host, dashboard) on Windows so that it outlives the CLI that started it, ignores Ctrl-C
// and the closing of that terminal, and shows no window. A child Bun spawns attached shares the launcher's console
// (Ctrl-C and closing it end the child) and sits in libuv's kill-on-close job; a detached one opens visible consoles for
// every console program it runs (spike S4). Here PowerShell starts the program through .NET with CreateNoWindow
// (CREATE_NO_WINDOW): its own console, never shown. libuv's job allows silent breakaway, so the grandchild is outside it.
// Chosen over bun:ffi CreateProcessW: no struct layouts per architecture and no handle plumbing for the log redirect.
//
// The program runs under `cmd /d /s /c`, which redirects stdout/stderr to the log. No path is put into any command
// text: each argv element and the log path travel in environment variables, which cmd expands once and never re-parses.

/** PowerShell, .NET and cmd start within this; past it the launch failed. */
export const LAUNCH_TIMEOUT_MS = 30_000;
const ARG_ENV = (i: number) => `CM_LAUNCH_A${i}`;
const LOG_ENV = "CM_LAUNCH_LOG";

// Writes the pid (or the error) to CM_LAUNCH_OUT; its own stdout is not read, as the started program inherits handles.
const TRY = [
  "$si = New-Object System.Diagnostics.ProcessStartInfo",
  "$si.FileName = (Join-Path $env:SystemRoot 'System32\\cmd.exe')",
  "$si.Arguments = $env:CM_LAUNCH_LINE",
  "$si.WorkingDirectory = $env:CM_LAUNCH_CWD",
  "$si.UseShellExecute = $false",
  "$si.CreateNoWindow = $true",
  "$p = [System.Diagnostics.Process]::Start($si)",
  "[IO.File]::WriteAllText($env:CM_LAUNCH_OUT, [string]$p.Id)",
].join("; ");
/** One line: `try { … } catch { … }` (no `;` may separate them). */
export const LAUNCH_SCRIPT = `$ErrorActionPreference = 'Stop'; try { ${TRY} } catch { [IO.File]::WriteAllText($env:CM_LAUNCH_OUT, 'error: ' + $_.Exception.Message); exit 1 }`;

export interface LaunchOptions { cwd: string; env: Record<string, string | undefined>; /** stdout/stderr appended here; null discards them. */ log: string | null }

/** The PowerShell argv and env that start `argv` hidden; pure. A `"` in any value is refused: Windows paths never hold one. */
export function launchSpec(argv: string[], o: LaunchOptions & { out: string }): { argv: string[]; env: Record<string, string | undefined> } {
  if (!argv.length) throw new Error("launch: empty argv");
  const bad = [...argv, o.log ?? "", o.cwd].find((a) => a.includes('"') || a.includes("\n"));
  if (bad !== undefined) throw new Error(`launch ${argv[0]}: an argument holds a quote or line break, which cmd cannot pass`);
  const vars = Object.fromEntries(argv.map((a, i) => [ARG_ENV(i), a]));
  const program = argv.map((_, i) => `"%${ARG_ENV(i)}%"`).join(" ");
  const sink = o.log === null ? "> NUL 2>&1" : `>> "%${LOG_ENV}%" 2>&1`;
  const line = `/d /s /c "${program} < NUL ${sink}"`;
  return {
    argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", LAUNCH_SCRIPT],
    env: { ...windowsPowerShellEnv(o.env), ...vars, ...(o.log === null ? {} : { [LOG_ENV]: o.log }), CM_LAUNCH_LINE: line, CM_LAUNCH_CWD: o.cwd, CM_LAUNCH_OUT: o.out },
  };
}

type LaunchSpec = ReturnType<typeof launchSpec>;

/** Runs the PowerShell of `specFor(out)` to its end; `text` is what it wrote to `out`. */
async function runPowerShell(specFor: (out: string) => LaunchSpec): Promise<{ code: number; text: string }> {
  const dir = mkdtempSync(join(tmpdir(), "cm-launch-"));
  const out = join(dir, "pid");
  try {
    const spec = specFor(out);
    const proc = Bun.spawn(spec.argv, { env: spec.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: LAUNCH_TIMEOUT_MS });
    const code = await proc.exited;
    return { code, text: existsSync(out) ? readFileSync(out, "utf8").trim() : "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const isPid = (n: number) => Number.isInteger(n) && n > 0;

/** Starts `argv` hidden and detached from this console; returns the pid of its cmd wrapper (the program's parent). */
export async function launchHidden(argv: string[], o: LaunchOptions): Promise<number> {
  const { code, text } = await runPowerShell((out) => launchSpec(argv, { ...o, out }));
  const pid = Number(text);
  if (code !== 0 || !isPid(pid)) throw new Error(`launch ${argv[0]} hidden: powershell exited ${code}: ${text || "no pid written"}`);
  return pid;
}

// launchHidden's program still sits in every job of ours that forbids breakaway, such as the service supervisor's
// kill-on-close job (service.win32.script.ts), and dies with it. For a program that must outlive that job, WMI's own
// service creates the process. Such a process inherits nothing from us, so the whole environment is passed along.

/** How long the script looks for the program under its cmd wrapper; well within LAUNCH_TIMEOUT_MS. */
export const CHILD_WAIT_S = 10;
/** Only the script needs these (and `=C:`, a hidden drive entry, is no variable); CM_LAUNCH_A* and _LOG stay for cmd. */
const NOT_PASSED = "^(=|CM_LAUNCH_(LINE|CWD|OUT|EXE)$)";
// Win32_ProcessStartup.CreateFlags: CREATE_NEW_CONSOLE (kept hidden by ShowWindow 0) and CREATE_UNICODE_ENVIRONMENT.
// First with CREATE_BREAKAWAY_FROM_JOB, in case WMI's provider host runs in a job; then without, if that is refused.
const FLAGS = 0x10 | 0x400;
const BREAKAWAY = 0x1000000;

// Writes the wrapper's pid as soon as it exists, then on the next line the program's pid or the error.
const OUTSIDE_TRY = [
  `$vars = [string[]]@([Environment]::GetEnvironmentVariables().GetEnumerator() | Where-Object { $_.Key -notmatch '${NOT_PASSED}' } | ForEach-Object { $_.Key + '=' + $_.Value })`,
  "$class = Get-CimClass -ClassName Win32_ProcessStartup",
  "$line = (Join-Path $env:SystemRoot 'System32\\cmd.exe') + ' ' + $env:CM_LAUNCH_LINE",
  `foreach ($flags in ${FLAGS | BREAKAWAY}, ${FLAGS}) { ` + [
    "$start = New-CimInstance -CimClass $class -ClientOnly -Property @{ ShowWindow = [uint16]0; CreateFlags = [uint32]$flags; EnvironmentVariables = $vars }",
    "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; CurrentDirectory = $env:CM_LAUNCH_CWD; ProcessStartupInformation = $start }",
    "if ($r.ReturnValue -eq 0) { break } }",
  ].join("; "),
  "if ($r.ReturnValue -ne 0) { throw ('Win32_Process.Create returned ' + $r.ReturnValue) }",
  "[IO.File]::WriteAllText($env:CM_LAUNCH_OUT, [string]$r.ProcessId + [char]10)",
  "$clock = [Diagnostics.Stopwatch]::StartNew()",
  "do { " + [
    "$child = Get-CimInstance -ClassName Win32_Process -Filter ('ParentProcessId=' + $r.ProcessId) | Where-Object { $_.Name -eq $env:CM_LAUNCH_EXE } | Select-Object -First 1",
    "if (-not $child) { Start-Sleep -Milliseconds 200 }",
  ].join("; ") + ` } until ($child -or $clock.Elapsed.TotalSeconds -ge ${CHILD_WAIT_S})`,
  `if (-not $child) { throw ('no ' + $env:CM_LAUNCH_EXE + ' under cmd within ${CHILD_WAIT_S} s') }`,
  "[IO.File]::AppendAllText($env:CM_LAUNCH_OUT, [string]$child.ProcessId)",
].join("; ");
export const OUTSIDE_SCRIPT = `$ErrorActionPreference = 'Stop'; try { ${OUTSIDE_TRY} } catch { [IO.File]::AppendAllText($env:CM_LAUNCH_OUT, 'error: ' + $_.Exception.Message); exit 1 }`;

/** Like launchSpec, for OUTSIDE_SCRIPT; pure. */
export function outsideSpec(argv: string[], o: LaunchOptions & { out: string }): LaunchSpec {
  const env = Object.fromEntries(Object.entries(o.env).filter(([name]) => !name.startsWith("=")));
  const spec = launchSpec(argv, { ...o, env });
  return { argv: spec.argv.with(-1, OUTSIDE_SCRIPT), env: { ...spec.env, CM_LAUNCH_EXE: win32.basename(argv[0]!) } };
}

/** The launch failed and what it started could not be ended: starting the program another way could make two. */
export class LaunchLeftoverError extends Error {}

/** What `launchOutsideJob` needs of the system; tests pass fakes. */
export interface OutsideDeps { run: typeof runPowerShell; /** Ends a process tree; the exit code of taskkill. */ endTree: (pid: number) => number | null }
const realOutside: OutsideDeps = {
  run: runPowerShell,
  endTree: (pid) => Bun.spawnSync(taskkillArgv(pid), { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true }).exitCode,
};
const TASKKILL_NOT_FOUND = 128;

/**
 * Starts `argv` hidden and in no job of ours; returns the program's own pid. When it throws, nothing it started is
 * left running, except with a LaunchLeftoverError.
 */
export async function launchOutsideJob(argv: string[], o: LaunchOptions, d: OutsideDeps = realOutside): Promise<number> {
  const { code, text } = await d.run((out) => outsideSpec(argv, { ...o, out }));
  const [first = "", second = ""] = text.split("\n", 2);
  const [wrapper, pid] = [Number(first), Number(second)];
  if (code === 0 && isPid(wrapper) && isPid(pid)) return pid;
  const why = `launch ${argv[0]} through WMI: powershell exited ${code}: ${text.replace(/\s+/g, " ") || "nothing written"}`;
  if (isPid(wrapper)) {
    const ended = d.endTree(wrapper);
    if (ended !== 0 && ended !== TASKKILL_NOT_FOUND) throw new LaunchLeftoverError(`${why}; taskkill of its process ${wrapper} exited ${ended}`);
  }
  throw new Error(why);
}
