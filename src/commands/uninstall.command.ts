import { rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { refreshPolicySnapshot } from "../install/install.service.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { formatOps, resolveTarget } from "../install/install.target.ts";
import { unlinkLive, unlinkLiveWindows } from "../install/live.link.ts";
import { removeSshPath } from "../install/ssh.path.ts";
import { uninstall } from "../install/uninstall.service.ts";
import { callerOf } from "../control/control.caller.ts";
import { removeDesktop } from "../desktop/desktop.install.ts";
import { assertOwnerUninstalls } from "../policy/policy.owner.ts";
import { removeServiceIfInstalled } from "../service/service.manager.ts";
import type { Command } from "./command.types.ts";
import { stopRunningHost } from "./host.command.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

/** `env` is a test seam. */
export async function runUninstall(args: string[], deps: { env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      scope: { type: "string", default: "user" },
      "purge-data": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const target = resolveTarget(values.scope!);
  // The helper has strong macOS permissions, so it goes first, with the last install (like the dashboard service).
  const others = Object.values((await loadManifest()).installs).filter((r) => r.settingsPath !== target.settingsPath);
  if (!values["dry-run"] && !others.length) {
    const caller = callerOf(deps.env);
    if (caller.agent) assertOwnerUninstalls(await loadConfig(), caller);
    const left = await removeDesktop();
    if (left.length) console.log(`${DESKTOP_NAME} was not removed completely:\n  ${left.join("\n  ")}`);
  }
  // One lock for the whole write phase (uninstall.service never takes it, so nothing re-enters).
  const write = async () => {
    const caller = callerOf(deps.env);
    // The owner's uninstall reads no policy: a broken config must not block it.
    if (caller.agent && !values["dry-run"]) assertOwnerUninstalls(await loadConfig(), caller);
    const done = await uninstall(target, { dryRun: values["dry-run"] });
    // A policy in another scope survives this uninstall; drop this scope's agent files from its snapshot.
    if (!values["dry-run"]) await refreshPolicySnapshot(await loadConfig());
    return done;
  };
  const ops = values["dry-run"] ? await write() : await withConfigLock(write);
  console.log(values["dry-run"] ? "Dry run, nothing written:" : `Uninstalled (${target.scope} scope):`);
  console.log(formatOps(ops));
  // The dashboard service runs the live binary of the user install; it goes once no install is left.
  if (!values["dry-run"] && !Object.keys((await loadManifest()).installs).length) {
    // The host runs that binary too: a `host serve` left behind would keep managers going with nothing installed.
    const host = await stopRunningHost().catch((e: unknown) => new Error(`could not stop the host: ${e instanceof Error ? e.message : String(e)}`));
    if (host instanceof Error) console.log(`${host.message}; stop it with: claude-manager host stop`);
    else if (host.pid !== null) console.log(`Stopped the host (pid ${host.pid}); managers suspended`);
    else if (host.killed.length) console.log(`Stopped ${host.killed.length} chat${host.killed.length === 1 ? "" : "s"} left running`);
    if (await removeServiceIfInstalled()) console.log("Removed the dashboard service");
    // The PATH link goes with the last install; a file in that spot that is not our link is never touched.
    if (unlinkLive()) console.log("Removed the claude-manager link from PATH");
    for (const line of removeSshPath()) console.log(line);
    const pathLine = process.platform === "win32" ? await unlinkLiveWindows() : null; // never throws: --purge-data still runs
    if (pathLine) console.log(pathLine);
  }
  if (values["purge-data"] && !values["dry-run"]) {
    const remaining = Object.keys((await loadManifest()).installs);
    if (remaining.length) {
      throw new CliError(`not purging data: still installed at\n  ${remaining.join("\n  ")}`);
    }
    await rm(appDir(), { recursive: true, force: true });
    console.log(`Deleted ${appDir()}`);
  }
  return 0;
}

export const uninstallCommand: Command = {
  name: "uninstall",
  summary: "Revert everything install wrote",
  usage: `Usage: claude-manager uninstall [options]

Removes the role files and settings keys written by "install". Files or keys
you edited afterwards are kept and reported. Your own agents are never touched.
When the last install goes, the running host is stopped (managers suspended).

Options:
  --scope <user|project>  Scope to uninstall (default: user)
  --purge-data            Also delete ${"~/.claude-manager"} (database, config, backups);
                          only allowed when no other scope is still installed
  --dry-run               Show what would change without writing`,
  run: (args) => runUninstall(args),
};
