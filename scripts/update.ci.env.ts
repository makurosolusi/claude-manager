// How the dashboard that the service runs learns of our release server. The service's own file carries the two addresses but not the
// flag that makes them count (ENV_KEYS in src/service/service.units.ts), so all three go into the user's own service environment.
import { UPDATE_TEST_ENV } from "../src/update/update.config.ts";
import { type Env, loginEnv, type Machine } from "./install.ci.machine.ts";
import { must } from "./install.ci.ts";

const TOOL_MS = 60_000;

/** All that src/update/update.config.ts reads. The server answers the API's path and the downloads alike. */
export const serverEnv = (base: string): Record<string, string> => ({ [UPDATE_TEST_ENV]: "1", CLAUDE_MANAGER_RELEASE_API: base, CLAUDE_MANAGER_RELEASE_DOWNLOAD: base });

/** Of a person's terminal, asking our server too. */
export const trialEnv = (mac: Machine, base: string): Env => ({ ...loginEnv(mac), ...serverEnv(base) });

/**
 * Before the service is installed, since only a process started afterwards gets it:
 * - Linux: the user's systemd passes its environment block to all it starts (systemctl(1), "Environment Commands").
 * - macOS: launchd sets it for all it starts from then on in the caller's context (launchctl(1), setenv). The service lives in
 *   gui/<uid>; when this job runs in another context, the variable is set again from inside that one.
 * - Windows: setx writes the user's environment in the registry, from which a new process of the interactive token gets its own.
 * No documentation promises that last step for the Task Scheduler, so the trial asks the running dashboard before the first case.
 */
export async function tellService(mac: Machine, vars: Record<string, string>): Promise<void> {
  const env = loginEnv(mac), all = Object.entries(vars);
  if (mac.platform === "linux") return void (await must(mac, ["systemctl", "--user", "set-environment", ...all.map(([k, v]) => `${k}=${v}`)], TOOL_MS, env));
  if (mac.platform === "win32") {
    for (const [k, v] of all) await must(mac, ["setx.exe", k, v], TOOL_MS, env);
    return;
  }
  for (const [k, v] of all) await must(mac, ["launchctl", "setenv", k, v], TOOL_MS, env);
  const gui = await must(mac, ["launchctl", "print", `gui/${mac.uid}`], TOOL_MS, env); // the whole environment of the user: looked at, never kept
  if (gui.includes(UPDATE_TEST_ENV)) return;
  mac.say("This job does not run in the context of the user's services; the environment is set from inside it.");
  for (const [k, v] of all) await must(mac, ["sudo", "-n", "launchctl", "asuser", String(mac.uid), "launchctl", "setenv", k, v], TOOL_MS, env);
}
