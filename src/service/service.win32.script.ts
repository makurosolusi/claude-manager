import { SERVICE_LOG_MAX_BYTES } from "./service.units.ts";

// The PowerShell the Windows task runs. It is the supervisor: Task Scheduler restarts a task only when its action cannot
// start (a non-zero exit counts as success, and whether /End kills the process tree is undocumented), so this script
// does both jobs itself. It puts ITSELF in a job object (KILL_ON_JOB_CLOSE) before starting anything, so every child is
// born inside the job (assigning a child after Start would race its own children) and dies with the script: ending the
// task, however Task Scheduler does it, ends the dashboard too and never leaves one holding the port. Needs nested
// jobs (Windows 8 and later), as Task Scheduler runs the task in a job of its own.

/** Wait between a failed exit and the next start (launchd and systemd wait 10 s; the first start of a crash loop is cheap here). */
export const SUPERVISE_THROTTLE_S = 5;
/** At most this many starts within SUPERVISE_WINDOW_S; past it the script exits 1 and stays down until `service start`. */
export const SUPERVISE_BURST = 5;
export const SUPERVISE_WINDOW_S = 120;

/** kernel32 job object calls; JOBOBJECT_EXTENDED_LIMIT_INFORMATION is class 9, KILL_ON_JOB_CLOSE is 0x2000. */
export const JOB_CSHARP = `using System;
using System.Runtime.InteropServices;
public static class CmJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinWs; public UIntPtr MaxWs; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A; public ulong B; public ulong C; public ulong D; public ulong E; public ulong F; }
  [StructLayout(LayoutKind.Sequential)] struct Ext { public Basic BasicLimit; public Io IoInfo; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  public static IntPtr Create() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Exception("CreateJobObject failed: " + Marshal.GetLastWin32Error());
    Ext ext = new Ext();
    ext.BasicLimit.LimitFlags = 0x2000;
    int size = Marshal.SizeOf(ext);
    IntPtr buf = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(ext, buf, false);
      if (!SetInformationJobObject(job, 9, buf, (uint)size)) throw new Exception("SetInformationJobObject failed: " + Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(buf); }
    return job;
  }
  public static void Assign(IntPtr job, IntPtr process) {
    if (!AssignProcessToJobObject(job, process)) throw new Exception("AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error());
  }
}`;

const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The supervisor script. `env` is set for the child; `line` is the `cmd` argument line that runs the dashboard with its
 * output appended to `log`. The loop restarts the child on any non-zero exit (the dashboard's restart request is 75),
 * stops on 0, and gives up with exit 1 after a crash loop. daemon.log is rotated before each start, while no child holds it.
 */
export function supervisorScript(env: Record<string, string>, line: string, log: string, maxLogBytes = SERVICE_LOG_MAX_BYTES): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...Object.entries(env).map(([k, v]) => `$env:${k} = ${ps(v)}`),
    `$log = ${ps(log)}`,
    "Add-Type -TypeDefinition @'",
    JOB_CSHARP,
    "'@",
    "$job = [CmJob]::Create()",
    "[CmJob]::Assign($job, [System.Diagnostics.Process]::GetCurrentProcess().Handle)",
    "$starts = New-Object 'System.Collections.Generic.Queue[datetime]'",
    "while ($true) {",
    `  if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt ${maxLogBytes}) { Move-Item -LiteralPath $log -Destination ($log + '.1') -Force }`,
    "  $now = Get-Date",
    `  while ($starts.Count -gt 0 -and ($now - $starts.Peek()).TotalSeconds -gt ${SUPERVISE_WINDOW_S}) { [void]$starts.Dequeue() }`,
    `  if ($starts.Count -ge ${SUPERVISE_BURST}) { exit 1 }`,
    "  $starts.Enqueue($now)",
    "  $si = New-Object System.Diagnostics.ProcessStartInfo",
    "  $si.FileName = (Join-Path $env:SystemRoot 'System32\\cmd.exe')",
    `  $si.Arguments = ${ps(line)}`,
    "  $si.UseShellExecute = $false",
    "  $si.CreateNoWindow = $true",
    "  $p = [System.Diagnostics.Process]::Start($si)",
    "  $p.WaitForExit()",
    "  if ($p.ExitCode -eq 0) { exit 0 }",
    `  Start-Sleep -Seconds ${SUPERVISE_THROTTLE_S}`,
    "}",
  ].join("\n");
}
