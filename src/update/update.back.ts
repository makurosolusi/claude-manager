import { chmodSync, copyFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { replaceExecutable } from "../install/exec.replace.ts";
import { exeSuffix } from "../install/live.binary.ts";
import { keptValid, previousBinPath, type PreviousInfo, readDataVersions, readPrevious } from "../install/previous.binary.ts";
import { holdBack } from "./update.held.ts";
import type { FileProgress, UpdateProgress } from "./update.progress.ts";
import { isStoppedOnPurpose } from "../service/service.manager.ts";
import { finishIn, keepPrevious, previousPath, resetSystemdFailed, restartDashboardService, restorePrevious } from "./update.rollback.ts";
import { assetName, compareVersions, installRelease } from "./update.service.ts";
import { clearStartLimit, ensureRunning, hostLineOf, messageOf, STAYS_STOPPED, type WaitDeps, waitHealthy } from "./update.wait.ts";

// Going back to the version that ran before the last upgrade (docs/plans/update-dialog-rollback-t2416.md, rule 3): run
// by the same detached helper as the update, or in the terminal by `update --back`.

const EXEC_MODE = 0o755;
/** The first release whose `update --finish` takes --no-dashboard; an older one restarts the dashboard itself. */
const NO_DASHBOARD_SINCE = "3.26.0";
export const takesNoDashboard = (version: string): boolean => compareVersions(version, NO_DASHBOARD_SINCE) >= 0;

export const NOTHING_EARLIER = "There is no earlier version on this computer to go back to";

/** Why going back from `current` is not possible, or null when it is. */
export function goBackBlocker(current: string, previous: PreviousInfo | undefined, data: Record<string, number>): string | null {
  if (!previous || compareVersions(previous.version, current) >= 0) return NOTHING_EARLIER;
  // A number that rose: the earlier program refuses to open that database.
  const rose = Object.entries(previous.data).some(([file, was]) => (data[file] ?? was) > was);
  return rose ? `${current} stored your data in a way ${previous.version} can't read, so going back isn't possible` : null;
}

/** What going back needs of the system; tests pass fakes. */
export interface BackDeps extends WaitDeps {
  current: string;
  /** Throws (with the reason) when this copy must not be changed now: sleep mode, app-managed, run from source. */
  assertReady: () => Promise<void>;
  previous: () => Promise<PreviousInfo | undefined>;
  /** The databases' schema numbers as they are now. */
  data: () => Record<string, number>;
  kept: (previous: PreviousInfo) => Promise<boolean>;
  /** Swaps the kept copy in, the running program going to `<target>.prev`. */
  useKept: () => Promise<void>;
  /** The same from the release of `version`, when there is no usable copy. */
  download: (version: string, ui: UpdateProgress) => Promise<void>;
  /** Holds the version being left back; returns how to undo that. */
  leave: (version: string) => () => void;
  /** The earlier binary goes live; returns what it printed. */
  finish: (version: string) => Promise<string>;
  restore: () => Promise<void>;
  dropPrevious: () => void;
}

/** check → (download) → swap → go live → (wait for the dashboard) → done, or the newer one is put back. Returns the exit code. */
export async function runGoBack(p: FileProgress, opts: { awaitDashboard: boolean }, d: BackDeps): Promise<number> {
  let swapped = false;
  let stay: (() => void) | undefined;
  const putBack = async (why: string): Promise<number> => {
    p.set({ phase: "rolling-back", step: `Putting ${d.current} back…`, error: why });
    try {
      await d.restore();
    } catch (err) {
      p.set({ phase: "failed", step: `Putting ${d.current} back failed`, error: `${why}; putting ${d.current} back also failed: ${messageOf(err)}` });
      if (opts.awaitDashboard) await ensureRunning(d, d.current);
      return 1;
    }
    try {
      stay?.();
    } catch (err) {
      console.error(`update: ${d.current} is back but could not be taken out of the held-back versions: ${messageOf(err)}`);
    }
    p.set({ phase: "rolled-back", step: `Back on ${d.current}`, error: why });
    if (opts.awaitDashboard) await ensureRunning(d, d.current);
    return 1;
  };
  const dropPrevious = () => {
    try {
      d.dropPrevious();
    } catch (err) {
      console.error(`update: could not remove the safety copy of ${d.current}: ${messageOf(err)}`);
    }
  };
  try {
    p.set({ phase: "checking", step: "Checking the earlier version…" });
    await d.assertReady();
    const previous = await d.previous();
    const blocked = goBackBlocker(d.current, previous, d.data());
    if (blocked || !previous) {
      p.set({ phase: "failed", step: "Nothing was changed", error: blocked ?? NOTHING_EARLIER });
      return 1;
    }
    const to = previous.version;
    p.set({ to });
    const before = opts.awaitDashboard ? await d.health() : null;
    if (await d.kept(previous)) await d.useKept();
    else {
      p.set({ phase: "downloading", step: `Downloading ${to}` });
      await d.download(to, p);
    }
    swapped = true;
    stay = d.leave(d.current); // before the restart, so no dashboard can take it again
    p.set({ phase: "restarting", step: "Restarting the engine…", done: 0, total: null });
    const hostLine = hostLineOf(await d.finish(to));
    const extra = hostLine ? { hostLine } : {};
    if (!opts.awaitDashboard) {
      p.set({ phase: "done-by-hand", step: `Went back to ${to}. This dashboard was started by hand: restart it yourself from its terminal`, ...extra });
      dropPrevious();
      return 0;
    }
    await clearStartLimit(d);
    p.set({ phase: "ready", step: "Restarting the dashboard…", ...extra });
    const result = await waitHealthy(d, to, before, true);
    if (result && result !== "stopped") return await putBack(result.why);
    p.set({ phase: "done", step: `Went back to ${to}${result === "stopped" ? STAYS_STOPPED : ""}` });
    dropPrevious();
    return 0;
  } catch (err) {
    if (swapped) return await putBack(messageOf(err));
    p.set({ phase: "failed", step: "Going back stopped; nothing was changed", error: messageOf(err) });
    return 1;
  }
}

/** Puts the kept copy at `target`, the running program first copied to `<target>.prev`. */
export async function swapInKept(target: string): Promise<void> {
  const tmp = join(dirname(target), `.${basename(target)}.back-${process.pid}${exeSuffix()}`);
  try {
    keepPrevious(target);
    copyFileSync(previousBinPath(), tmp);
    chmodSync(tmp, EXEC_MODE);
    replaceExecutable(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`putting the kept copy ${previousBinPath()} at ${target} failed: ${messageOf(err)}`, { cause: err });
  }
}

/** The real system for the binary at `target`. */
export function backDeps(target: string, current: string, over: Pick<BackDeps, "assertReady" | "answers" | "health"> & Partial<BackDeps>): BackDeps {
  return {
    current,
    previous: readPrevious,
    data: readDataVersions,
    kept: keptValid,
    useKept: () => swapInKept(target),
    download: (version, ui) => installRelease(`v${version}`, target, assetName(), undefined, ui, { keepPrevious: true }),
    leave: (version) => holdBack(version, "left"),
    finish: (version) => finishIn(target, takesNoDashboard(version) ? { dashboard: false } : {}),
    restore: () => restorePrevious(target),
    dropPrevious: () => rmSync(previousPath(target), { force: true }),
    restartService: restartDashboardService,
    stopped: () => isStoppedOnPurpose(),
    resetFailed: resetSystemdFailed,
    sleep: (ms) => Bun.sleep(ms),
    now: Date.now,
    ...over,
  };
}
