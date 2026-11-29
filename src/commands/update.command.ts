import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { assetName, compareVersions, fetchLatestTag, installRelease, isCompiledBinary } from "../update/update.service.ts";
import type { Command } from "./command.types.ts";
import { goLive } from "./install.command.ts";

/** Internal flag: the new binary runs install's three go-live steps itself, so the snapshot carries its version. */
const FINISH_FLAG = "finish";

/** Runs `<target> update --finish` and fails with its exit code. */
async function finishIn(target: string, noLink: boolean): Promise<void> {
  const proc = Bun.spawn([target, "update", `--${FINISH_FLAG}`, ...(noLink ? ["--no-link"] : [])], { stdin: "ignore", stdout: "inherit", stderr: "inherit", env: process.env });
  const code = await proc.exited;
  if (code !== 0) throw new CliError(`the new binary is in place, but going live failed (exit ${code}). Fix: run "claude-manager install"`);
}

export const updateCommand: Command = {
  name: "update",
  summary: "Update the claude-manager binary to the latest release",
  usage: `Usage: claude-manager update [--check] [--no-link]

Downloads the latest GitHub release for this OS/arch, verifies its SHA256
checksum, replaces the running binary in place (macOS and Linux), then has the
new binary go live: promote it, recompile the policy snapshot and restart a
running host, and refresh the PATH link to the live binary. Refused while sleep mode is on.

Options:
  --check    Only report whether a newer release is available
  --no-link  Do not (re)link the binary on PATH to the live binary`,
  async run(args) {
    const { values } = parseArgs({ args, options: { check: { type: "boolean", default: false }, "no-link": { type: "boolean", default: false }, [FINISH_FLAG]: { type: "boolean", default: false } } });
    if (values[FINISH_FLAG]) {
      const live = await goLive(realpathSync(process.execPath), { link: !values["no-link"] });
      console.log(`live binary ${live.version}${live.hostPid === null ? "" : `; host restarted (pid ${live.hostPid})`}`);
      for (const line of live.linkLines) console.log(line);
      return 0;
    }
    if (!values.check) {
      if (process.platform === "win32") {
        throw new CliError("self-update is not supported on Windows (experimental build); download the new .exe from the releases page manually");
      }
      if (!isCompiledBinary()) throw new CliError('running from source; update with "git pull" instead');
    }

    const current = pkg.version;
    const tag = await fetchLatestTag();
    const latest = tag.replace(/^v/, "");
    if (compareVersions(tag, current) <= 0) {
      console.log(`up to date (${current})`);
      return 0;
    }
    if (values.check) {
      console.log(`${latest} available (current ${current}); run "claude-manager update"`);
      return 0;
    }
    // A host restart mid-night would suspend the managers the owner left working.
    assertAwake(await loadConfig());
    // realpath so a symlinked install (e.g. ~/.local/bin -> elsewhere) replaces the real file, not the link.
    const target = realpathSync(process.execPath);
    await installRelease(tag, target, assetName());
    // This process still runs the old code: the new binary promotes itself, recompiles the snapshot and restarts the host.
    await finishIn(target, values["no-link"]);
    console.log(`updated ${current} -> ${latest}`);
    return 0;
  },
};
