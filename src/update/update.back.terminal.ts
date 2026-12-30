import { CliError } from "../cli.error.ts";
import type { Ask } from "../control/control.caller.ts";
import { wrapHook } from "../install/hook.command.form.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { readDataVersions, readPrevious } from "../install/previous.binary.ts";
import { listDashboards } from "../server/dashboard.registry.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { realPath } from "../storage/path.real.ts";
import { isStoppedOnPurpose } from "../service/service.manager.ts";
import { backDeps, type BackDeps, goBackBlocker, NOTHING_EARLIER, runGoBack, takesNoDashboard } from "./update.back.ts";
import { allowAgain } from "./update.held.ts";
import { assertUpdatableNow, dashboardProbe, type HelperDeps, helperDeps, runUpdateHelper } from "./update.helper.ts";
import { withUpdateLock } from "./update.lock.ts";
import { FINAL_PHASES, type FileProgress, stderrProgress, type UpdateRunState } from "./update.progress.ts";
import { finishIn } from "./update.rollback.ts";
import { releaseVersion } from "./update.service.ts";

// `claude-manager update` and `update --back` in the terminal: the same runs as the dashboard's. Going live restarts the
// engine and a service's dashboard here, so such a dashboard is waited for and the old version comes back if it breaks.

const DASHBOARD_PROBE_MS = 2_000;

/**
 * The address of the running dashboard that going live restarts, or null: none, one started by hand, or one whose
 * restart waits for open terminals. Only such a dashboard is waited for.
 */
export async function supervisedDashboard(): Promise<string | null> {
  for (const entry of listDashboards().filter((e) => pidAlive(e.pid))) {
    const url = `http://127.0.0.1:${entry.port}`;
    try {
      const res = await fetch(`${url}/api/update/run`, { signal: AbortSignal.timeout(DASHBOARD_PROBE_MS) });
      const view = (await res.json()) as { supervised?: unknown; openShells?: unknown };
      if (view.supervised === true && view.openShells === 0) return url;
    } catch (err) {
      console.error(`update: the dashboard on port ${entry.port} is not waited for, it did not answer: ${(err as Error).message}`);
    }
  }
  return null;
}

/** The run's state kept in memory, its steps printed as they come. */
function terminalProgress(): { p: FileProgress; last: () => Partial<UpdateRunState> } {
  const ui = stderrProgress();
  let state: Partial<UpdateRunState> = {};
  const p: FileProgress = {
    ...ui,
    set: (patch) => {
      state = { ...state, ...patch };
      // "checking" was printed by the command; how the run ended is printed by the caller.
      if (patch.step && patch.phase !== "checking" && !FINAL_PHASES.includes(patch.phase ?? "starting")) ui.step(patch.step);
    },
  };
  return { p, last: () => state };
}

const didNotWork = (version: string, backOn: string): string => `${version} did not work on this computer; you are back on ${backOn}`;

export interface TerminalUpdateOptions { noLink: boolean; again: boolean }

/** Installs the release `tag`, already checked to be newer than `current` and allowed here. Returns the exit code. */
export async function updateFromTerminal(current: string, tag: string, opts: TerminalUpdateOptions, over: Partial<HelperDeps> = {}, watch = supervisedDashboard): Promise<number> {
  const target = realPath(process.execPath);
  const latest = releaseVersion(tag)!;
  // One update at a time with the dashboard's Update button (update.lock.ts).
  return await withUpdateLock(async () => {
    if (opts.again) allowAgain(latest);
    const url = await watch();
    const deps: HelperDeps = {
      ...helperDeps(target, url ?? ""),
      current,
      assertReady: async () => {},
      fetchTag: async () => tag,
      liveAhead: async () => undefined,
      finish: () => finishIn(target, { noLink: opts.noLink }),
      ...over,
    };
    const { p, last } = terminalProgress();
    const code = await runUpdateHelper(p, { awaitDashboard: url !== null }, deps);
    const { phase, step, error } = last();
    if (phase === "rolled-back") console.error(didNotWork(latest, current));
    else if (code !== 0) console.error(`${step}: ${error}`);
    return code;
  });
}

export interface TerminalBackOptions { yes: boolean; noLink: boolean; ask: Ask | null }

export async function goBackFromTerminal(current: string, opts: TerminalBackOptions, over: Partial<BackDeps> = {}, watch = supervisedDashboard): Promise<number> {
  const target = realPath(process.execPath);
  let probe = dashboardProbe("", 0); // asked only once a dashboard was found, below
  const deps = backDeps(target, current, {
    assertReady: async () => {
      await assertUpdatableNow();
      wrapHook(liveBinPath(), []); // throws, before any write, for a path the hooks can't run from
    },
    answers: (version) => probe.answers(version),
    health: () => probe.health(),
    // The earlier binary may not know that a stopped service stays stopped, so it is told to leave the dashboard alone.
    finish: async (version) => finishIn(target, { noLink: opts.noLink, ...(takesNoDashboard(version) && (await isStoppedOnPurpose()) ? { dashboard: false } : {}) }),
    previous: readPrevious,
    data: readDataVersions,
    ...over,
  });
  // Checked before asking: nobody is asked about something that will be refused.
  await deps.assertReady();
  const previous = await deps.previous();
  const blocked = goBackBlocker(current, previous, deps.data());
  if (blocked || !previous) throw new CliError(blocked ?? NOTHING_EARLIER);
  if (!opts.yes) {
    if (!opts.ask) throw new CliError("going back needs a confirmation; pass --yes when not on a terminal");
    if (!opts.ask(`Go back to ${previous.version}? Your chats and settings stay. ${current} is not offered here again. [y/N]`)) throw new CliError("Cancelled, nothing changed.");
  }
  const url = await watch();
  if (url) probe = dashboardProbe(url, Date.now()); // also finds one that comes back on another port
  const { p, last } = terminalProgress();
  const code = await withUpdateLock(() => runGoBack(p, { awaitDashboard: url !== null }, deps));
  const { phase, step, error } = last();
  if (code === 0) console.log(`went back ${current} -> ${previous.version}`);
  else console.error(phase === "rolled-back" ? didNotWork(previous.version, current) : `${step}: ${error}`);
  return code;
}
