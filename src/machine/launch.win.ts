import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsPowerShellEnv } from "./powershell.env.ts";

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

/** Starts `argv` hidden and detached from this console; returns the pid of its cmd wrapper (the program's parent). */
export async function launchHidden(argv: string[], o: LaunchOptions): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "cm-launch-"));
  const out = join(dir, "pid");
  try {
    const spec = launchSpec(argv, { ...o, out });
    const proc = Bun.spawn(spec.argv, { env: spec.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: LAUNCH_TIMEOUT_MS });
    const code = await proc.exited;
    const text = existsSync(out) ? readFileSync(out, "utf8").trim() : "";
    const pid = Number(text);
    if (code !== 0 || !Number.isInteger(pid) || pid <= 0) throw new Error(`launch ${argv[0]} hidden: powershell exited ${code}: ${text || "no pid written"}`);
    return pid;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
