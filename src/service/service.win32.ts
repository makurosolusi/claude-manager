import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { RESTART_EXIT_CODE, serviceArgs, serviceEnv, serviceLogPath } from "./service.units.ts";
import { supervisorScript } from "./service.win32.script.ts";
import type { Plan, RunResult, ServicePlatform, Step } from "./service.platform.ts";

// Windows: a Task Scheduler task in the current user's context (logon trigger, interactive token, no admin). The task
// runs a hidden PowerShell (service.win32.script.ts) that supervises the dashboard: it starts it with no window, waits,
// and restarts it after a failed exit, so the task stays "Running" while the dashboard lives and `schtasks /End` ends both.

export const TASK_NAME = "claude-manager";
// Task Scheduler restarts a task only when its action cannot start; the script restarts the dashboard itself. This
// covers a failure to start PowerShell.
const RESTART_INTERVAL = "PT1M";
const RESTART_COUNT = 3;
/** Below the default 7: the dashboard is a background service. */
const TASK_PRIORITY = 5;
/** How long `/End` may take to leave the task not Running before the next step. */
const STOP_WAIT_S = 10;
const STOP_POLL_MS = 500;
/** Printed when `/Create` fails: its "Access is denied" says nothing about the cause. */
export const CREATE_HINT = `Task Scheduler refused the task. The task needs no administrator rights, so "Access is denied" means a policy or security software blocks new scheduled tasks for your account (Group Policy: Task Scheduler > "Prohibit New Task Creation"). Ask whoever manages this PC, or run "claude-manager dashboard" by hand.`;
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
 * The PowerShell that supervises the dashboard (service.win32.script.ts); `cmd /c` redirects its output to the log.
 * No quote, `%` or line break may reach cmd (it would re-parse them): Windows paths never hold one.
 */
export function dashboardScript(env: Record<string, string>, args: string[], log: string): string {
  const bad = [...args, log].find((a) => /["%\r\n]/.test(a));
  if (bad !== undefined) throw new Error(`service task: "${bad}" holds a quote, % or line break, which cmd cannot pass; refusing to write the task`);
  return supervisorScript(env, `/d /s /c ""${args.join('" "')}" < NUL >> "${log}" 2>&1"`, log);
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
    <Priority>${TASK_PRIORITY}</Priority>
    <RestartOnFailure><Interval>${RESTART_INTERVAL}</Interval><Count>${RESTART_COUNT}</Count></RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xml(POWERSHELL)}</Command><Arguments>${xml(psArgs)}</Arguments></Exec>
  </Actions>
</Task>
`;
}

/** `Get-ScheduledTask` state → running. No pid: the scheduler does not report one. */
export function parseTaskState(out: RunResult): { running: boolean } {
  return { running: out.code === 0 && /^Running\s*$/m.test(out.stdout) };
}

/** Blocks until the task is no longer Running (or does not exist), so a following `/Run` is not ignored by IgnoreNew. */
const waitStopped: Step = {
  argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
    `$t = $null; for ($i = 0; $i -lt ${Math.ceil((STOP_WAIT_S * 1000) / STOP_POLL_MS)}; $i++) { $t = Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue; if (-not $t -or $t.State -ne 'Running') { exit 0 }; Start-Sleep -Milliseconds ${STOP_POLL_MS} }; [Console]::Error.WriteLine('${TASK_NAME} is still running ${STOP_WAIT_S} s after schtasks /End'); exit 1`],
};

/**
 * `inDashboard`: this process is the dashboard the task runs. It must not `/End` its own task (that kills it before it
 * answers), so there a restart or stop is an exit the script reacts to (75 starts it again, 0 stops it), and a new
 * definition is registered in place (it applies from the next start). From a terminal, `/End`, wait, `/Run`.
 */
export function win32Platform(userId: string, inDashboard = false): ServicePlatform {
  const schtasks = (...a: string[]): Step => ({ argv: ["schtasks.exe", ...a] });
  const end: Step = { ...schtasks("/End", "/TN", TASK_NAME), mayFail: true }; // fails when the task is not running
  const run = schtasks("/Run", "/TN", TASK_NAME);
  const create: Step = { ...schtasks("/Create", "/TN", TASK_NAME, "/XML", taskXmlPath(), "/F"), hint: CREATE_HINT };
  const del: Step = { ...schtasks("/Delete", "/TN", TASK_NAME, "/F"), mayFail: true };
  const plan = (p: Partial<Plan>): Plan => ({ pre: [], post: [], ...p });
  const write = () => ({ path: taskXmlPath(), content: `\uFEFF${renderTaskXml(userId)}`, encoding: "utf16le" as const });
  return {
    name: "win32",
    unitPath: taskXmlPath,
    install: () => (inDashboard ? plan({ write: write(), post: [create], exit: RESTART_EXIT_CODE }) : plan({ write: write(), post: [end, waitStopped, create, run] })),
    uninstall: () => (inDashboard ? plan({ remove: taskXmlPath(), post: [del], exit: 0 }) : plan({ remove: taskXmlPath(), post: [end, waitStopped, del] })),
    start: () => plan({ post: inDashboard ? [] : [run] }),
    stop: () => (inDashboard ? plan({ exit: 0 }) : plan({ post: [end] })),
    restart: () => (inDashboard ? plan({ exit: RESTART_EXIT_CODE }) : plan({ post: [end, waitStopped, run] })),
    statusStep: () => ({ argv: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", STATE_SCRIPT], mayFail: true }),
    parseStatus: parseTaskState,
  };
}
