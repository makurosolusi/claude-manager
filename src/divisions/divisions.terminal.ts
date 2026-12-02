import { applyConfig } from "../config/config.apply.ts";
import { callerOf } from "../control/control.caller.ts";
import { switchTarget } from "../host/manager.switch.ts";
import { setProjectDefault } from "./divisions.service.ts";

// A session in the owner's own terminal can't be restarted by claude-manager. Making the division the project default
// writes `agent` into the project's settings.local.json; /restart then picks it up, unless the session was started with
// --agent, which pins its agent (PLAN/spike.restart.md).

/** The one line the owner (or the manager, word for word) gets after a terminal session's project setting changed. */
export const restartHint = (label: string): string =>
  `Type /restart in that session to continue this conversation as ${label}'s manager. ` +
  "If it still shows the old manager, it was started with --agent: type /exit, then run: claude --continue";

/** Makes `name` the default division of `project` (config and its settings.local.json `agent`); returns the restart line. */
export async function switchTerminalSession(name: string, project: string, opts: { force?: boolean } = {}): Promise<string> {
  let label = "";
  await applyConfig((config) => {
    const target = switchTarget(config, name);
    label = target.label;
    return setProjectDefault(config, target.division, project);
  }, { caller: callerOf(), forceAgentSetting: opts.force });
  return restartHint(label);
}
