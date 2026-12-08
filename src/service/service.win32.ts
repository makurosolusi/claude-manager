import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { serviceArgs, serviceEnv, serviceLogPath } from "./service.units.ts";
import type { Plan, RunResult, ServicePlatform, Step } from "./service.platform.ts";

// Windows: a Task Scheduler task in the current user's context (logon trigger, interactive token, no admin). The task
// runs a hidden PowerShell that starts the dashboard through .NET with CreateNoWindow and waits for it, so the task
// stays "Running" while the dashboard lives, `schtasks /End` stops it, and a failed exit is retried by the scheduler.

export const TASK_NAME = "claude-manager";
const RESTART_INTERVAL = "PT1M";
const RESTART_COUNT = 3;
const POWERSHELL = "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
/** The state names Get-ScheduledTask prints are the .NET enum's, so they stay English on every Windows language. */
const STATE_SCRIPT = `$ErrorActionPreference = 'Stop'; (Get-ScheduledTask -TaskName '${TASK_NAME}').State`;

export const taskXmlPath = () => join(appDir(), "claude-manager.task.xml");
/** `DOMAIN\user` as the task principal wants it; just the user name when no domain is known. */
export const windowsUserId = (user: string, env: NodeJS.ProcessEnv = process.env) => (env.USERDOMAIN ? `${env.USERDOMAIN}\\${user}` : user);

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
/** A PowerShell single-quoted literal. */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
const encode = (script: string) => Buffer.from(script, "utf16le").toString("base64");

/** The unit's environment without PATH: the interactive token already carries the user's current one, Claude Code's folders included. */
export function winEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const { PATH: _path, ...rest } = serviceEnv(env);
  return rest;
}

/**
 * The PowerShell that runs the dashboard: sets the unit's environment, then `cmd /c` redirects its output to the log.
 * No quote, `%` or line break may reach cmd (it would re-parse them): Windows paths never hold one.
 */
export function dashboardScript(env: Record<string, string>, args: string[], log: string): string {
  const bad = [...args, log].find((a) => /["%\r\n]/.test(a));
  if (bad !== undefined) throw new Error(`service task: "${bad}" holds a quote, % or line break, which cmd cannot pass; refusing to write the task`);
  const line = `/d /s /c ""${args.join('" "')}" < NUL >> "${log}" 2>&1"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    ...Object.entries(env).map(([k, v]) => `$env:${k} = ${ps(v)}`),
    "$si = New-Object System.Diagnostics.ProcessStartInfo",
    "$si.FileName = (Join-Path $env:SystemRoot 'System32\\cmd.exe')",
    `$si.Arguments = ${ps(line)}`,
    "$si.UseShellExecute = $false",
    "$si.CreateNoWindow = $true",
    "$p = [System.Diagnostics.Process]::Start($si)",
    "$p.WaitForExit()",
    "exit $p.ExitCode",
  ].join("; ");
}

/** The task definition (schtasks /XML). The caller writes it as UTF-16 with a BOM, which schtasks always accepts. */
export function renderTaskXml(userId: string, env = winEnv(), args = serviceArgs(), log = serviceLogPath()): string {
  const psArgs = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${encode(dashboardScript(env, args, log))}`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>claude-manager dashboard</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${xml(userId)}</UserId></LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>${xml(userId)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>${RESTART_INTERVAL}</Interval><Count>${RESTART_COUNT}</Count></RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xml(POWERSHELL)}</Command><Arguments>${xml(psArgs)}</Arguments></Exec>
  </Actions>
</Task>
`;
}

/** Steps as one PowerShell script: wait for the HTTP answer to flush, then run each (a failing step does not stop the rest). */
export const detachScript = (steps: Step[], log: string): string =>
  ["Start-Sleep -Seconds 1", ...steps.map((s) => `& ${s.argv.map(ps).join(" ")} *>> ${ps(log)}`)].join("; ");
export const detachArgv = (steps: Step[], log: string): string[] => ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encode(detachScript(steps, log))];

/** `Get-ScheduledTask` state → running. No pid: the scheduler does not report one. */
export function parseTaskState(out: RunResult): { running: boolean } {
  return { running: out.code === 0 && /^Running\s*$/m.test(out.stdout) };
}

export function win32Platform(userId: string): ServicePlatform {
  const schtasks = (...a: string[]): Step => ({ argv: ["schtasks.exe", ...a] });
  const end: Step = { ...schtasks("/End", "/TN", TASK_NAME), mayFail: true }; // fails when the task is not running
  const run = schtasks("/Run", "/TN", TASK_NAME);
  const plan = (p: Partial<Plan>): Plan => ({ pre: [], post: [], ...p });
  return {
    name: "win32",
    unitPath: taskXmlPath,
    install: () => plan({
      write: { path: taskXmlPath(), content: `﻿${renderTaskXml(userId)}`, encoding: "utf16le" },
      post: [end, schtasks("/Create", "/TN", TASK_NAME, "/XML", taskXmlPath(), "/F"), run],
    }),
    uninstall: () => plan({ remove: taskXmlPath(), post: [end, { ...schtasks("/Delete", "/TN", TASK_NAME, "/F"), mayFail: true }] }),
    start: () => plan({ post: [run] }),
    stop: () => plan({ post: [end] }),
    restart: () => plan({ post: [end, run] }),
    statusStep: () => ({ argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", STATE_SCRIPT], mayFail: true }),
    parseStatus: parseTaskState,
  };
}
