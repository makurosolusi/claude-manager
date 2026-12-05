import { win32 } from "node:path";

// Windows has no ~/.local/bin and a symlink needs Developer Mode, so the live binary's folder goes on the user PATH
// (HKCU\Environment\Path) instead. The value is read and written raw: [Environment]::GetEnvironmentVariable expands
// %VAR% entries and SetEnvironmentVariable writes REG_SZ, which would freeze the owner's %USERPROFILE%\... entries. The
// write keeps REG_EXPAND_SZ, then SetEnvironmentVariable on an unused name broadcasts WM_SETTINGCHANGE so new terminals
// see the change. Values travel in env vars, never inside the script text.

const DIR_ENV = "CLAUDE_MANAGER_USER_PATH";
const POWERSHELL_TIMEOUT_MS = 30_000;

const READ_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
  "if ($k) { [Console]::Out.Write($k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')); $k.Close() }",
].join("; ");

const WRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
  `$k.SetValue('Path', $env:${DIR_ENV}, 'ExpandString')`,
  "$k.Close()",
  "[Environment]::SetEnvironmentVariable('CLAUDE_MANAGER_PATH_NOTIFY', $null, 'User')",
].join("; ");

/** One PowerShell run: argv (the script as -EncodedCommand, UTF-16LE base64) and the extra env it reads. */
export interface PowerShellRun { cmd: string[]; env: Record<string, string> }

/** Windows PowerShell 5.1 by absolute path: it ships with every Windows 10/11, and no PATH lookup is involved. */
export const powershellExe = (systemRoot: string = process.env.SystemRoot ?? "C:\\Windows") =>
  win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");

/** The command that reads the raw user PATH (`read`) or writes `value` as the new one (`write`). */
export function userPathCommand(op: "read" | "write", value?: string, systemRoot?: string): PowerShellRun {
  const script = op === "read" ? READ_SCRIPT : WRITE_SCRIPT;
  if (op === "write" && value === undefined) throw new Error("userPathCommand: write needs a value");
  return {
    cmd: [powershellExe(systemRoot), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded(script)],
    env: op === "write" ? { [DIR_ENV]: value! } : {},
  };
}

const norm = (p: string) => p.trim().replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();

/**
 * The user PATH with `dir` added at the end or removed; undefined when nothing changes (already there, or not there to
 * remove). Matching ignores case, slashes and a trailing backslash; every other entry stays exactly as it was.
 */
export function mergeUserPath(raw: string, dir: string, op: "add" | "remove"): string | undefined {
  if (/[;"]/.test(dir)) throw new Error(`refusing to put ${JSON.stringify(dir)} on the user PATH: it holds a ";" or a quote`);
  const parts = raw.split(";");
  const has = parts.some((p) => norm(p) === norm(dir));
  if (op === "add") return has ? undefined : raw === "" ? dir : `${raw.replace(/;$/, "")};${dir}`;
  return has ? parts.filter((p) => norm(p) !== norm(dir)).join(";") : undefined;
}

async function runPowerShell(run: PowerShellRun, what: string): Promise<string> {
  const proc = Bun.spawn(run.cmd, { env: { ...process.env, ...run.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${what}: powershell exited ${code}: ${err.trim().slice(0, 300)}`);
  return out;
}

/** Adds or removes `dir` on the user PATH; true when the registry changed. */
export async function editUserPath(dir: string, op: "add" | "remove"): Promise<boolean> {
  const raw = await runPowerShell(userPathCommand("read"), "read the user PATH");
  const next = mergeUserPath(raw, dir, op);
  if (next === undefined) return false;
  await runPowerShell(userPathCommand("write", next), `${op === "add" ? "add" : "remove"} ${dir} on the user PATH`);
  return true;
}
