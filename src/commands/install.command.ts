import { parseArgs } from "node:util";
import { realPath } from "../storage/path.real.ts";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, saveConfig } from "../config/config.store.ts";
import { withDefaultSnapshot } from "../divisions/divisions.service.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { restartHostReport, restartLine, restartViaHelper } from "../host/host.restart.ts";
import { install, reapplyAll, refreshPolicySnapshot } from "../install/install.service.ts";
import { formatOps, resolveTarget } from "../install/install.target.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveBinPath, type LiveInfo, promoteBinary } from "../install/live.binary.ts";
import { linkDir, linkLive } from "../install/live.link.ts";
import { addSshPath } from "../install/ssh.path.ts";
import { ensurePolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { restartDashboardOrDefer } from "../server/dashboard.update.ts";
import { addStopLimit } from "../service/service.manager.ts";
import { autoStatusLine } from "../statusline/statusline.service.ts";
import { isCompiledBinary } from "../update/update.service.ts";
import type { Command } from "./command.types.ts";

/** What `install` says last: nothing to choose, nothing to set up. */
export const INSTALL_NEXT_STEPS = `Open Claude and just work; your main session is the manager.
See what happens: claude-manager open`;

/**
 * The three steps every install and update runs, in order, so the binary, the snapshot and the host agree (session
 * consistency): (1) promote `src` to the live binary and re-render every recorded install so all hooks point at the live
 * path; (2) create, migrate or re-apply the policy (protection off and agents not asking, unless the owner chose otherwise; stamped with this binary's version); (3)
 * restart a running host at once (chats keep running, restart.ts) so it runs the live binary, and an installed dashboard
 * service, so it doesn't serve a stale build, unless terminals are open in it (then the dashboard offers the restart,
 * dashboard.update.ts); run from inside a host chat, a detached helper does both (`restartViaHelper`);
 * (4) unless `link` is false, link `claude-manager` on PATH to the live binary (live.link.ts), so the terminal runs the hooks' binary. An install written before this binary was live has its lifecycle
 * hooks on the downloaded file; the manifest holds the old hook groups, so they are replaced, not duplicated. Only
 * install and update call this: builds never go live. Must run in the binary being promoted (see update.command.ts).
 */
export async function goLive(src: string, opts: { link?: boolean; dashboard?: boolean } = {}, env: NodeJS.ProcessEnv = process.env): Promise<LiveInfo & { protection: string; statusLine: string | null; hostPid: number | null; hostLine: string | null; serviceRestarted: boolean; dashboardLine: string | null; linkLines: string[] }> {
  const info = await promoteBinary(src);
  await withConfigLock(async () => {
    try {
      await reapplyAll(await loadConfig(), src);
    } catch (err) {
      const problem = `${info.version} is the live binary, but pointing the installed hooks at it failed: ${(err as Error).message}`;
      throw Object.assign(new CliError(`${problem}. Fix: run "claude-manager install --force"`), { cause: err });
    }
  });
  const protection = await ensurePolicy();
  const statusLine = await autoStatusLine(src);
  await addStopLimit(); // before any restart below, or by the update helper (`dashboard: false`)
  const engine = env[HOST_SESSION_ENV] ? await restartViaHelper(env) : null;
  const host = engine ?? (await restartHostReport());
  const hostLine = host ? restartLine(host.report) : null;
  // The helper (`host restart`) applies the same deferral. `dashboard: false` (the update button) leaves the dashboard to the update helper, which restarts it after the page was told.
  const dash = opts.dashboard === false ? { serviceRestarted: false, openShells: 0 } : engine ?? (await restartDashboardOrDefer(hostLine));
  const dashboardLine = dash.openShells !== 0 ? deferredDashboardLine(dash.openShells) : null;
  return { ...info, protection, statusLine, hostPid: host?.pid ?? null, hostLine, serviceRestarted: dash.serviceRestarted, dashboardLine, linkLines: opts.link === false ? [] : await linkWithSsh() };
}

/** Install's note when the dashboard restart waits for the owner's open terminals (null: an older dashboard that can't say). */
export const deferredDashboardLine = (n: number | null) =>
  n === null
    ? "Dashboard not restarted: it is an older version that can't say whether terminals are open in it. Run claude-manager service restart when they are done."
    : `Dashboard not restarted: ${n} terminal${n === 1 ? " is" : "s are"} open in it. Use Restart dashboard in the app when they are done.`;

/** The PATH link, plus the marked block that lets `ssh host claude-manager` find it (ssh.path.ts). */
async function linkWithSsh(): Promise<string[]> {
  const lines = await linkLive();
  const ssh = addSshPath(linkDir());
  return ssh ? [...lines, ssh] : lines;
}

export interface InstallClaudeOptions {
  scope?: string;
  mainAgent?: string;
  force?: boolean;
  dryRun?: boolean;
  /** Link `claude-manager` on PATH to the live binary (default true). */
  link?: boolean;
  /** The binary to promote to live (the setup app passes the one bundled in the app); default: this process when compiled. */
  binary?: string;
}

/** The whole `install` flow (agents, settings, policy snapshot, then go live), shared by the install command and `setup apply`. */
export async function installClaudeSetup(opts: InstallClaudeOptions = {}) {
  const target = resolveTarget(opts.scope ?? "user");
  const binary = opts.binary ?? (isCompiledBinary() ? realPath(process.execPath) : undefined);
  if (binary) wrapHook(liveBinPath(), []); // throws, before any write, for a path the hooks can't run from
  // Like update: it rewrites hooks and settings and restarts the host, which would suspend the managers left working.
  if (!opts.dryRun) assertAwake(await loadConfig());
  // One lock for the whole write phase (install.service never takes it, so nothing re-enters): a dashboard write can't interleave.
  const write = async () => {
    const loaded = await loadConfig();
    // Store Default's team on the first real install, so a preset a later release adds joins no team by itself.
    const config = opts.dryRun ? loaded : withDefaultSnapshot(loaded);
    if (config !== loaded) await saveConfig(config);
    const ops = await install(target, config, { mainAgent: opts.mainAgent, force: opts.force, dryRun: opts.dryRun, execPath: opts.binary });
    // New agent files must enter the snapshot's matrix as rows, or their calls read the `unknown` row.
    if (!opts.dryRun) await refreshPolicySnapshot(config);
    return ops;
  };
  const ops = opts.dryRun ? await write() : await withConfigLock(write);
  if (opts.dryRun) return { ops, live: null, protection: null, statusLine: null, target };
  // After the lock is released: goLive and applyPolicy take the config lock themselves. Source runs keep the dev hook path.
  const live = binary ? await goLive(binary, { link: opts.link !== false }) : null;
  const protection = live ? live.protection : canApplyHook() ? await ensurePolicy() : null;
  const statusLine = live ? live.statusLine : canApplyHook() ? await autoStatusLine() : null;
  return { ops, live, protection, statusLine, target };
}

export const installCommand: Command = {
  name: "install",
  summary: "Install role agents + tier models into Claude Code",
  usage: `Usage: claude-manager install [options]

Writes one subagent file per role to <scope>/.claude/agents/ and maps the
opus/sonnet/haiku aliases to your tier models via settings.json "env".
Everything written is recorded so "uninstall" can revert it exactly.
A compiled binary also copies itself to ~/.claude-manager/bin/claude-manager,
the live binary every hook runs, re-applies the policy to point at it, and links
the binary on PATH to it. A file there that is not claude-manager is never touched.
It then restarts the engine at once (running chats keep going) and the dashboard
service; with terminals open in the dashboard, that restart waits for your click.

Options:
  --scope <user|project>  user = ~/.claude (default), project = ./.claude
  --main-agent <role>     Also make <role> the main session agent (e.g. manager).
                          Not needed: any main session can manage workers
  --no-link               Do not put the binary on PATH (skips the link in
                          $CLAUDE_MANAGER_INSTALL_DIR, default ~/.local/bin)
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
        "no-link": { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
      },
    });
    const { ops, live, protection, statusLine, target } = await installClaudeSetup({
      scope: values.scope!, mainAgent: values["main-agent"], force: values.force, dryRun: values["dry-run"], link: !values["no-link"],
    });
    if (values["dry-run"]) {
      console.log(`Dry run, nothing written:\n${formatOps(ops)}`);
      return 0;
    }
    const kept = ops.filter((o) => o.op === "keep-modified");
    // At most six lines, whatever was there before.
    console.log([
      `Installed claude-manager ${pkg.version} (${target.scope} scope).`,
      ...(kept.length ? [`Kept ${kept.length} of your own file(s) as they are: ${kept.map((o) => o.path).join(", ")}`] : []),
      ...(live?.linkLines.length ? [live.linkLines.join(" ")] : []),
      ...(live?.hostLine ? [live.hostLine] : []),
      ...(live?.dashboardLine ? [live.dashboardLine] : []),
      ...(protection || statusLine ? [[statusLine, protection].filter(Boolean).join(" ")] : []),
      INSTALL_NEXT_STEPS,
    ].join("\n"));
    return 0;
  },
};
