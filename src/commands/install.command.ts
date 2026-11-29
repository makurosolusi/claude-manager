import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { restartHost } from "../host/host.ensure.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { install, reapplyAll, refreshPolicySnapshot } from "../install/install.service.ts";
import { formatOps, resolveTarget } from "../install/install.target.ts";
import { type LiveInfo, promoteBinary } from "../install/live.binary.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { restartServiceIfInstalled } from "../service/service.manager.ts";
import { isCompiledBinary } from "../update/update.service.ts";
import type { Command } from "./command.types.ts";

/** What `install` prints when it is done: one recommendation, then the two ways in. */
export const INSTALL_NEXT_STEPS = `
Next steps:
  claude-manager policy apply balanced   Recommended: per-role permissions, so agents stop prompting for every tool
  claude-manager dashboard               Usage, cost and agents in the browser
  claude --agent manager                 Start a swarm session`;

/**
 * The three steps every install and update runs, in order, so the binary, the snapshot and the host agree (session
 * consistency): (1) promote `src` to the live binary and re-render every recorded install so all hooks point at the live
 * path; (2) recompile the policy snapshot by re-applying an enabled policy (stamped with this binary's version); (3)
 * restart a running host so it runs the live binary, and an installed dashboard service, so it doesn't serve a stale build. An install written before this binary was live has its lifecycle
 * hooks on the downloaded file; the manifest holds the old hook groups, so they are replaced, not duplicated. Only
 * install and update call this: builds never go live. Must run in the binary being promoted (see update.command.ts).
 */
export async function goLive(src: string): Promise<LiveInfo & { hostPid: number | null; serviceRestarted: boolean }> {
  const info = await promoteBinary(src);
  await withConfigLock(async () => {
    try {
      await reapplyAll(await loadConfig(), src);
    } catch (err) {
      const problem = `${info.version} is the live binary, but pointing the installed hooks at it failed: ${(err as Error).message}`;
      throw Object.assign(new CliError(`${problem}. Fix: run "claude-manager install --force"`), { cause: err });
    }
  });
  const config = await loadConfig();
  if (config.policy?.enabled && (await loadManifest()).policy) await applyPolicy((c) => c);
  const hostPid = await restartHost();
  return { ...info, hostPid, serviceRestarted: await restartServiceIfInstalled() };
}

export const installCommand: Command = {
  name: "install",
  summary: "Install role agents + tier models into Claude Code",
  usage: `Usage: claude-manager install [options]

Writes one subagent file per role to <scope>/.claude/agents/ and maps the
opus/sonnet/haiku aliases to your tier models via settings.json "env".
Everything written is recorded so "uninstall" can revert it exactly.
A compiled binary also copies itself to ~/.claude-manager/bin/claude-manager,
the live binary every hook runs, and re-applies the policy to point at it.

Options:
  --scope <user|project>  user = ~/.claude (default), project = ./.claude
  --main-agent <role>     Also make <role> the main session agent (e.g. manager).
                          Without it, start a swarm with: claude --agent manager
  --force                 Back up and overwrite files and settings keys not managed by
                          claude-manager, or edited since it wrote them
  --dry-run               Show what would change without writing`,
  async run(args) {
    const { values } = parseArgs({
      args,
      options: {
        scope: { type: "string", default: "user" },
        "main-agent": { type: "string" },
        force: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
      },
    });
    const target = resolveTarget(values.scope!);
    // Like update: it rewrites hooks and settings and restarts the host, which would suspend the managers left working.
    if (!values["dry-run"]) assertAwake(await loadConfig());
    // One lock for the whole write phase (install.service never takes it, so nothing re-enters): a dashboard write can't interleave.
    const write = async () => {
      const config = await loadConfig();
      const ops = await install(target, config, { mainAgent: values["main-agent"], force: values.force, dryRun: values["dry-run"] });
      // New agent files must enter the snapshot's matrix as rows, or their calls read the `unknown` row.
      if (!values["dry-run"]) await refreshPolicySnapshot(config);
      return ops;
    };
    const ops = values["dry-run"] ? await write() : await withConfigLock(write);
    console.log(values["dry-run"] ? "Dry run, nothing written:" : `Installed (${target.scope} scope):`);
    console.log(formatOps(ops));
    if (values["dry-run"]) return 0;
    // After the lock is released: goLive and applyPolicy take the config lock themselves. Source runs keep the dev hook path.
    if (isCompiledBinary()) {
      const live = await goLive(realpathSync(process.execPath));
      console.log(`\nLive binary ${live.version}: hooks now run it, not ${live.from}`);
      if (live.hostPid !== null) console.log(`host restarted on the live binary (pid ${live.hostPid})`);
      if (live.serviceRestarted) console.log("dashboard service restarted on the live binary");
    }
    console.log(INSTALL_NEXT_STEPS);
    return 0;
  },
};
