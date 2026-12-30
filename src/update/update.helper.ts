import { rmSync } from "node:fs";
import pkg from "../../package.json" with { type: "json" };
import { loadConfig } from "../config/config.store.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveBinPath, probeVersion } from "../install/live.binary.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { listDashboards } from "../server/dashboard.registry.ts";
import { assertUpdatableHere } from "../setup/setup.state.ts";
import { realPath } from "../storage/path.real.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { CliError } from "../cli.error.ts";
import { fileProgress, type FileProgress, type UpdateRunState } from "./update.progress.ts";
import { readLive, liveAheadMessage } from "./update.local.ts";
import { withUpdateLock } from "./update.lock.ts";
import { finishIn, previousPath, restorePrevious } from "./update.rollback.ts";
import { assetName, compareVersions, fetchLatestTag, installRelease, isCompiledBinary, releaseVersion } from "./update.service.ts";
import { backDeps, runGoBack } from "./update.back.ts";
import { holdBack } from "./update.held.ts";
import { ANSWER_WAIT_MS, hostLineOf, messageOf, waitAnswer } from "./update.wait.ts";

// The detached helper the dashboard's Update button starts (`claude-manager update --progress-file …`): it outlives the
// dashboard it restarts, so it is the one that knows whether the new version came up, and puts the old binary back if not.

export { ANSWER_WAIT_MS };

const PROBE_TIMEOUT_MS = 2_000;
const LIVE_PROBE_TIMEOUT_MS = 2_000;

/** What the helper needs of the system; tests pass fakes. */
export interface HelperDeps {
  current: string;
  /** Throws (a CliError with the reason) when this copy must not be updated now: sleep mode, app-managed, run from source. */
  assertReady: () => Promise<void>;
  fetchTag: () => Promise<string>;
  /** Downloads, verifies and swaps the binary, keeping the old one at `<target>.prev`; throws before any swap on a bad download. */
  install: (tag: string, ui: FileProgress) => Promise<void>;
  /** The new binary goes live without the dashboard; returns what it printed. */
  finish: () => Promise<string>;
  restore: () => Promise<void>;
  /** The note when the installed (live) binary is newer than `latest`, else undefined; going back to an older release is never done. */
  liveAhead: (latest: string) => Promise<string | undefined>;
  /** `version` did not work here: it is not offered on this computer again. */
  holdBack: (version: string) => void;
  /** Deletes `<target>.prev` once the update is confirmed. */
  dropPrevious: () => void;
  /** True when a dashboard of `version` is running and answers. */
  answers: (version: string) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/**
 * The whole run, written to `p` as it goes: check → download → swap → go live → (await-dashboard) wait for the new
 * dashboard → done. A bad download aborts before the swap; anything wrong after it rolls back. Returns the exit code.
 */
export async function runUpdateHelper(p: FileProgress, opts: { awaitDashboard: boolean }, d: HelperDeps): Promise<number> {
  const rollBack = async (why: string): Promise<number> => {
    p.set({ phase: "rolling-back", step: "Going back to the previous version…", error: why });
    try {
      await d.restore();
    } catch (err) {
      p.set({ phase: "failed", step: "Rolling back failed", error: `${why}; rolling back also failed: ${messageOf(err)}` });
      return 1;
    }
    // Before the final phase is written, so the page sees the version held back as soon as it sees the run end.
    try {
      if (latest) d.holdBack(latest);
    } catch (err) {
      console.error(`update: could not record that ${latest} did not work here: ${messageOf(err)}`);
    }
    p.set({ phase: "rolled-back", step: `Back on ${d.current}`, error: why });
    return 1;
  };
  // The new version is confirmed (or there is no dashboard to confirm it on): the old binary is not needed any more.
  const dropPrevious = () => {
    try {
      d.dropPrevious();
    } catch (err) {
      console.error(`update: could not remove the old binary kept for rollback: ${messageOf(err)}`);
    }
  };
  let swapped = false;
  let latest: string | undefined;
  try {
    p.set({ phase: "checking", step: "Checking latest release…" });
    await d.assertReady();
    const tag = await d.fetchTag();
    latest = releaseVersion(tag);
    const nothing = async (step: string): Promise<number> => (p.set({ phase: "done", step }), 0);
    if (!latest) return await nothing(`The latest release ${tag} is not a plain version; nothing to update (current ${d.current})`);
    const order = compareVersions(latest, d.current);
    if (order === 0) return await nothing(`Already up to date (${d.current})`);
    // Never a downgrade: a newer local build, or an installed binary ahead of the release, is left alone.
    if (order < 0) return await nothing(`This build (${d.current}) is newer than the latest release ${latest}; nothing to do`);
    const ahead = await d.liveAhead(latest);
    if (ahead) return await nothing(`${ahead}; nothing to do`);
    p.set({ phase: "downloading", step: `Downloading ${latest}`, to: latest });
    await d.install(tag, p);
    swapped = true;
    p.set({ phase: "restarting", step: "Restarting the engine…", done: 0, total: null });
    const hostLine = hostLineOf(await d.finish());
    if (!opts.awaitDashboard) {
      p.set({ phase: "done-by-hand", step: `Updated to ${latest}. This dashboard was started by hand: restart it yourself from its terminal`, ...(hostLine ? { hostLine } : {}) });
      dropPrevious();
      return 0;
    }
    p.set({ phase: "ready", step: "Restarting the dashboard…", ...(hostLine ? { hostLine } : {}) });
    if (await waitAnswer(d, latest)) {
      p.set({ phase: "done", step: `Updated to ${latest}` });
      dropPrevious();
      return 0;
    }
    return await rollBack(`${latest} did not answer within ${ANSWER_WAIT_MS / 1000} s`);
  } catch (err) {
    if (swapped) return await rollBack(messageOf(err));
    p.set({ phase: "failed", step: "Update stopped; nothing was changed", error: messageOf(err) });
    return 1;
  }
}

/** A dashboard of `version` is registered and alive, and `probeUrl` (the address it is bound to) gets an HTTP answer, whatever the status. */
async function dashboardAnswers(probeUrl: string, version: string): Promise<boolean> {
  if (!listDashboards().some((e) => pidAlive(e.pid) && typeof e.version === "string" && compareVersions(e.version, version) === 0)) return false;
  try {
    await fetch(`${probeUrl}/api/session`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return true;
  } catch {
    return false; // refused or timed out: not up yet, the caller asks again
  }
}

/** Throws a CliError (with the reason in the owner's words) when this copy must not be updated now: app-managed, run from source, sleep mode. */
export async function assertUpdatableNow(): Promise<void> {
  await assertUpdatableHere(false);
  if (!isCompiledBinary()) throw new CliError('running from source; update with "git pull" instead');
  assertAwake(await loadConfig()); // a host restart mid-night would suspend the managers the owner left working
}

/** `update --progress-file <path> [--go-back] [--await-dashboard --probe-url <url>]`: the real helper. */
export async function updateHelperMain(statePath: string, opts: { awaitDashboard: boolean; probeUrl: string | undefined; goBack?: boolean }): Promise<number> {
  if (opts.awaitDashboard && !opts.probeUrl) throw new CliError("--await-dashboard needs --probe-url");
  const target = realPath(process.execPath);
  const initial: UpdateRunState = { phase: "starting", step: "Starting…", done: 0, total: null, from: pkg.version, to: null, pid: process.pid, supervised: opts.awaitDashboard, ...(opts.goBack ? { kind: "back" as const } : {}) };
  const deps: HelperDeps = {
    current: pkg.version,
    assertReady: async () => {
      await assertUpdatableNow();
      wrapHook(liveBinPath(), []); // throws, before any write, for a path the hooks can't run from
    },
    fetchTag: () => fetchLatestTag(),
    install: (tag, ui) => installRelease(tag, target, assetName(), undefined, ui, { keepPrevious: true }),
    finish: () => finishIn(target, { dashboard: false }),
    restore: () => restorePrevious(target),
    liveAhead: async (latest) => liveAheadMessage(await readLive(liveBinPath(), (bin) => probeVersion(bin, LIVE_PROBE_TIMEOUT_MS)), latest),
    holdBack: (version) => void holdBack(version, "failed"),
    dropPrevious: () => rmSync(previousPath(target), { force: true }),
    answers: (version) => dashboardAnswers(opts.probeUrl ?? "", version),
    sleep: (ms) => Bun.sleep(ms),
    now: Date.now,
  };
  const run = (ui: FileProgress) =>
    opts.goBack
      ? runGoBack(ui, { awaitDashboard: opts.awaitDashboard }, backDeps(target, pkg.version, { answers: deps.answers, assertReady: deps.assertReady }))
      : runUpdateHelper(ui, { awaitDashboard: opts.awaitDashboard }, deps);
  let p: FileProgress | undefined;
  try {
    // One update at a time with `claude-manager update` in a terminal: the lock is held until the run ends. The state
    // file is written only once the lock is ours, so a helper that lost never overwrites the winner's state.
    return await withUpdateLock(() => run((p = fileProgress(statePath, initial))));
  } catch (err) {
    if (!p) throw err; // never got the lock: the other update owns the state file; the CLI prints this into update.log
    p.set({ phase: "failed", step: "Update stopped; nothing was changed", error: messageOf(err) });
    return 1;
  }
}
