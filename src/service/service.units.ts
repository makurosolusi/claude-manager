import { homedir } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { liveBinPath } from "../install/live.binary.ts";

// What the OS supervisor runs: the launchd plist (macOS) and the systemd --user unit (Linux), plus their paths.

export const SERVICE_LABEL = "dev.claude-manager.dashboard";
export const SYSTEMD_UNIT = "claude-manager.service";
/** Set in the unit's environment; the dashboard reads it to know a supervisor will restart it. */
export const SUPERVISED_ENV = "CLAUDE_MANAGER_SUPERVISED";
/** Exit code the supervised dashboard uses to ask for a restart (EX_TEMPFAIL); any non-zero exit restarts it. */
export const RESTART_EXIT_CODE = 75;
/** launchd waits at least this long between restarts. */
const THROTTLE_S = 10;
/** Only these variables (plus CLAUDE_MANAGER_*) reach the unit: never the whole env, never a secret. */
const ENV_KEYS = ["PATH", "HOME", "USER", "LANG", "TMPDIR"];
const APP_ENV_PREFIX = "CLAUDE_MANAGER_";

const home = () => process.env.HOME || homedir();
export const isSupervised = (env: NodeJS.ProcessEnv = process.env) => env[SUPERVISED_ENV] === "1";
export const serviceLogPath = () => join(appDir(), "logs", "daemon.log");
export const plistPath = () => join(home(), "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
export const systemdUnitPath = () => join(process.env.XDG_CONFIG_HOME || join(home(), ".config"), "systemd", "user", SYSTEMD_UNIT);
/** The command the supervisor runs: the live binary's dashboard (it never opens a browser). */
export const serviceArgs = () => [liveBinPath(), "dashboard"];

/** The whitelisted variables from `env`, plus the supervised marker. */
export function serviceEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && (ENV_KEYS.includes(k) || k.startsWith(APP_ENV_PREFIX))) out[k] = v;
  }
  out[SUPERVISED_ENV] = "1";
  return out;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const str = (s: string) => `<string>${xml(s)}</string>`;

/** LaunchAgent: start at login, restart on a non-zero exit, keep the host child alive when the dashboard goes. */
export function renderPlist(env = serviceEnv(), args = serviceArgs(), log = serviceLogPath()): string {
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>${str(v)}`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(SERVICE_LABEL)}
  <key>ProgramArguments</key>
  <array>${args.map(str).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict>
${vars}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>${THROTTLE_S}</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key>${str(log)}
  <key>StandardErrorPath</key>${str(log)}
</dict>
</plist>
`;
}

/** systemd quoting: backslash and double quote escaped, `%` doubled (specifier). */
const sq = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

/** systemd --user unit: restart on failure, KillMode=process so host children survive a dashboard restart. */
export function renderUnit(env = serviceEnv(), args = serviceArgs(), log = serviceLogPath()): string {
  return `[Unit]
Description=claude-manager dashboard

[Service]
ExecStart=${args.map(sq).join(" ")}
${Object.entries(env).map(([k, v]) => `Environment=${sq(`${k}=${v}`)}`).join("\n")}
Restart=on-failure
KillMode=process
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}
