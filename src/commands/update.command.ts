import { rmSync } from "node:fs";
import { parseArgs } from "node:util";
import { realPath } from "../storage/path.real.ts";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveBinPath, probeVersion } from "../install/live.binary.ts";
import { terminalAsk } from "../control/control.caller.ts";
import { assertUpdatableHere } from "../setup/setup.state.ts";
import { liveAheadMessage, localBuildVerdict, readLive, sameFile } from "../update/update.local.ts";
import { assetName, compareVersions, fetchLatestTag, installRelease, isCompiledBinary, releaseVersion } from "../update/update.service.ts";
import { tccUpdateNote } from "../service/service.manager.ts";
import { allowAgain, heldBackOf } from "../update/update.held.ts";
import { updateHelperMain } from "../update/update.helper.ts";
import { goBackFromTerminal } from "../update/update.back.terminal.ts";
import { withUpdateLock } from "../update/update.lock.ts";
import { stderrProgress } from "../update/update.progress.ts";
import { FINISH_FLAG, finishIn, previousPath } from "../update/update.rollback.ts";
import type { Command } from "./command.types.ts";
import { goLive } from "./install.command.ts";

const LIVE_PROBE_TIMEOUT_MS = 2_000;

export const updateCommand: Command = {
  name: "update",
  summary: "Update the claude-manager binary to the latest release",
  usage: `Usage: claude-manager update [--check] [--no-link] [--yes] [--again]
       claude-manager update --back [--yes] [--no-link]

Downloads the latest GitHub release for this OS/arch, verifies its SHA256
checksum, replaces the running binary in place, then has the
new binary go live: promote it, recompile the policy snapshot and restart a
running host, and refresh the PATH link to the live binary. Refused while sleep mode is on.

Options:
  --check    Only report whether a newer release is available
  --no-link  Do not (re)link the binary on PATH to the live binary
  --yes      When this build is newer than the installed one, run its "install" instead of only saying so;
             with --back, go back without asking
  --back     Go back to the version that ran before the last update. The one you leave is not offered here again
  --again    Update although the newest version did not work here or you went back from it`,
  async run(args) {
    const { values } = parseArgs({
      args,
      options: {
        check: { type: "boolean", default: false }, back: { type: "boolean", default: false }, again: { type: "boolean", default: false }, "no-link": { type: "boolean", default: false }, yes: { type: "boolean", default: false }, [FINISH_FLAG]: { type: "boolean", default: false },
        // Internal: --no-dashboard leaves the dashboard to the helper; the rest hand the run to the dashboard's Update button helper (update.helper.ts).
        "no-dashboard": { type: "boolean", default: false }, "go-back": { type: "boolean", default: false }, "progress-file": { type: "string" }, "await-dashboard": { type: "boolean", default: false }, "probe-url": { type: "string" },
      },
    });
    if (values["progress-file"]) return await updateHelperMain(values["progress-file"], { awaitDashboard: values["await-dashboard"], probeUrl: values["probe-url"], goBack: values["go-back"] });
    if (values[FINISH_FLAG]) {
      const live = await goLive(realPath(process.execPath), { link: !values["no-link"], dashboard: !values["no-dashboard"] });
      console.log(`live binary ${live.version}${live.hostPid === null ? "" : `; host restarted (pid ${live.hostPid})`}`);
      if (live.hostLine) console.log(live.hostLine);
      if (live.dashboardLine) console.log(live.dashboardLine);
      for (const line of live.linkLines) console.log(line);
      console.log(live.protection);
      if (live.statusLine) console.log(live.statusLine);
      return 0;
    }
    if (values.back && (values.again || values.check)) throw new CliError("--back cannot be combined with --again or --check");
    // The app owns its own copy: replacing the binary under it would leave the app and the command on different versions.
    await assertUpdatableHere(values.check!);
    if (!values.check) {
      if (!isCompiledBinary()) throw new CliError('running from source; update with "git pull" instead');
    }

    const current = pkg.version;
    if (values.back) return await goBackFromTerminal(current, { yes: values.yes!, noLink: values["no-link"]!, ask: terminalAsk() });
    // The running binary may be a newer local build than the installed one: compare with the live binary first.
    const live = await readLive(liveBinPath(), (bin) => probeVersion(bin, LIVE_PROBE_TIMEOUT_MS));
    const self = process.execPath;
    // Source runs (bun) are not a build to install; only compiled binaries get the local verdict.
    const local = isCompiledBinary() ? localBuildVerdict(current, self, sameFile(self, liveBinPath()), live) : undefined;
    if (local) {
      console.log(local.message);
      if (values.yes && !values.check && local.offerInstall) {
        return await Bun.spawn([self, "install", ...(values["no-link"] ? ["--no-link"] : [])], { stdin: "inherit", stdout: "inherit", stderr: "inherit", env: process.env }).exited;
      }
      return 0;
    }
    const ui = stderrProgress();
    if (!values.check) ui.step("Checking latest release…");
    const tag = await fetchLatestTag();
    const latest = releaseVersion(tag);
    if (!latest) {
      console.log(`the latest release ${tag} is not a plain version (x.y.z); nothing to update (current ${current})`);
      return 0;
    }
    const ahead = liveAheadMessage(live, latest);
    if (ahead) {
      console.log(ahead);
      return 0;
    }
    if (compareVersions(latest, current) <= 0) {
      console.log(`up to date (${current})`);
      return 0;
    }
    const held = heldBackOf(latest);
    if (held && !values.again) {
      const why = held === "left" ? `you went back from ${latest}` : `${latest} did not work on this computer`;
      console.log(`${why}, so it is not installed; to install it anyway run "claude-manager update --again"`);
      return 0;
    }
    if (values.check) {
      console.log(`${latest} available (current ${current}); run "claude-manager update"`);
      return 0;
    }
    // A host restart mid-night would suspend the managers the owner left working.
    assertAwake(await loadConfig());
    wrapHook(liveBinPath(), []); // throws, before any write, for a path the hooks can't run from
    // realpath so a symlinked install (e.g. ~/.local/bin -> elsewhere) replaces the real file, not the link.
    const target = realPath(process.execPath);
    // One update at a time with the dashboard's Update button (update.lock.ts).
    await withUpdateLock(async () => {
      if (held) allowAgain(latest);
      // `.prev` is where the lasting copy for going back is taken from once the new binary goes live.
      await installRelease(tag, target, assetName(), undefined, ui, { keepPrevious: true });
      // This process still runs the old code: the new binary promotes itself, recompiles the snapshot and restarts the host.
      ui.step("Restarting host…");
      await finishIn(target, { noLink: values["no-link"] });
      rmSync(previousPath(target), { force: true });
    });
    console.log(`updated ${current} -> ${latest}`);
    const note = tccUpdateNote();
    if (note) console.log(note);
    return 0;
  },
};
