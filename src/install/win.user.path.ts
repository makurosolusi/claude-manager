import { win32 } from "node:path";
import { windowsPowerShellEnv } from "../machine/powershell.env.ts";

// Windows has no ~/.local/bin and a symlink needs Developer Mode, so the live binary's folder goes on the user PATH
// (HKCU\Environment\Path) instead. The value is read and written raw: [Environment]::GetEnvironmentVariable expands
// %VAR% entries and SetEnvironmentVariable writes REG_SZ, which would freeze the owner's %USERPROFILE%\... entries. The
// write keeps the value's kind (REG_SZ or REG_EXPAND_SZ; a new value is REG_EXPAND_SZ), then SetEnvironmentVariable on
// an unused name broadcasts WM_SETTINGCHANGE so new terminals see the change. Values travel in env vars, never inside
// the script text.

const VALUE_ENV = "CLAUDE_MANAGER_USER_PATH";
const KIND_ENV = "CLAUDE_MANAGER_USER_PATH_KIND";
const POWERSHELL_TIMEOUT_MS = 30_000;
/** Windows' limit for one environment variable's value, in characters. */
export const MAX_ENV_VALUE = 32_767;

/** Prints the value's kind on the first line (`None` when there is no Path value), then the raw value. */
const READ_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
  "$kind = 'None'; $v = ''",
  "if ($k) { if ($k.GetValueNames() -contains 'Path') { $kind = $k.GetValueKind('Path').ToString(); $v = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames') }; $k.Close() }",
  "[Console]::Out.Write($kind + [char]10 + $v)",
].join("; ");

/** An empty value deletes Path rather than leaving an empty one behind. */
const WRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
  `if ([string]::IsNullOrEmpty($env:${VALUE_ENV})) { $k.DeleteValue('Path', $false) } else { $k.SetValue('Path', $env:${VALUE_ENV}, $env:${KIND_ENV}) }`,
  "$k.Close()",
  "[Environment]::SetEnvironmentVariable('CLAUDE_MANAGER_PATH_NOTIFY', $null, 'User')",
].join("; ");

/** The registry kinds a user PATH may have; anything else is refused rather than rewritten. */
type PathKind = "String" | "ExpandString";

/** One PowerShell run: argv (the script as -EncodedCommand, UTF-16LE base64) and the extra env it reads. */
export interface PowerShellRun { cmd: string[]; env: Record<string, string> }

/** Windows PowerShell 5.1 by absolute path: it ships with every Windows 10/11, and no PATH lookup is involved. */
export const powershellExe = (systemRoot: string = process.env.SystemRoot ?? "C:\\Windows") =>
  win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");

/** The command that reads the raw user PATH (`read`) or writes `value` of `kind` as the new one (`write`). */
export function userPathCommand(op: "read" | "write", value?: string, systemRoot?: string, kind: PathKind = "ExpandString"): PowerShellRun {
  const script = op === "read" ? READ_SCRIPT : WRITE_SCRIPT;
  if (op === "write" && value === undefined) throw new Error("userPathCommand: write needs a value");
  if (op === "write" && value!.length > MAX_ENV_VALUE) throw new Error(`refusing to write a user PATH of ${value!.length} characters: Windows allows ${MAX_ENV_VALUE}`);
  return {
    cmd: [powershellExe(systemRoot), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded(script)],
    env: op === "write" ? { [VALUE_ENV]: value!, [KIND_ENV]: kind } : {},
  };
}

/** The read script's output: the value's kind (a missing value becomes a new REG_EXPAND_SZ) and the raw value. */
export function parseUserPathRead(out: string): { kind: PathKind; raw: string } {
  const nl = out.indexOf("\n");
  const kind = (nl < 0 ? out : out.slice(0, nl)).trim();
  const raw = nl < 0 ? "" : out.slice(nl + 1);
  if (kind === "None" || kind === "") return { kind: "ExpandString", raw: "" };
  if (kind !== "String" && kind !== "ExpandString") throw new Error(`the user PATH is a registry ${kind} value, not a string; left alone`);
  return { kind, raw };
}

const norm = (p: string) => p.trim().replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();

/**
 * The user PATH with `dir` added at the end or removed; undefined when nothing changes (already there, or not there to
 * remove). Matching ignores case, slashes and a trailing backslash; every other entry stays exactly as it was.
 */
export function mergeUserPath(raw: string | null | undefined, dir: string, op: "add" | "remove"): string | undefined {
  if (!dir.trim() || /[;"]/.test(dir)) throw new Error(`refusing to put ${JSON.stringify(dir)} on the user PATH: it is empty or holds a ";" or a quote`);
  raw ??= "";
  const parts = raw.split(";");
  const has = parts.some((p) => norm(p) === norm(dir));
  const base = raw.replace(/;+$/, "");
  if (op === "add") return has ? undefined : base === "" ? dir : `${base};${dir}`;
  return has ? parts.filter((p) => norm(p) !== norm(dir)).join(";") : undefined;
}

async function runPowerShell(run: PowerShellRun, what: string): Promise<string> {
  const proc = Bun.spawn(run.cmd, { env: { ...windowsPowerShellEnv(), ...run.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${what}: powershell exited ${code}: ${err.trim().slice(0, 300)}`);
  return out;
}

/** Adds or removes `dir` on the user PATH; true when the registry changed. */
export async function editUserPath(dir: string, op: "add" | "remove"): Promise<boolean> {
  const { kind, raw } = parseUserPathRead(await runPowerShell(userPathCommand("read"), "read the user PATH"));
  const next = mergeUserPath(raw, dir, op);
  if (next === undefined) return false;
  await runPowerShell(userPathCommand("write", next, undefined, kind), `${op} ${dir} on the user PATH`);
  return true;
}
