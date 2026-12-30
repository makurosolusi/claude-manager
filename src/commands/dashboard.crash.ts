import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { liveInfo } from "../install/live.binary.ts";
import { readPrevious } from "../install/previous.binary.ts";
import { forgetStop } from "../service/service.manager.ts";
import { isSupervised, RESTART_EXIT_CODE } from "../service/service.units.ts";
import { crashVerdict, markEnd, readStarts, recordStart, STEADY_AFTER_MS, triedKey, writeStarts } from "../update/update.crash.ts";
import { FINAL_PHASES } from "../update/update.progress.ts";
import { currentRun, probeUrlFor, realRunDeps, type RunDeps, startUpdateRun, UPDATE_EXIT_CODE } from "../update/update.run.ts";
import { awakeTimer } from "../update/update.wait.ts";

// The supervised dashboard's side of update.crash.ts: notes this start and how it ends, and starts going back when the
// version keeps stopping. Nothing here may change the exit code or signal the service sees, or stop the start.

const ON_PURPOSE_CODES = new Set([0, RESTART_EXIT_CODE, UPDATE_EXIT_CODE]);
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** The address cannot be had: not the version's fault. */
const ADDRESS_CODES = new Set(["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"]);

export function addressRefused(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  // serveDashboard turns EADDRINUSE into a CliError without a code.
  return ADDRESS_CODES.has(e.code ?? "") || ADDRESS_CODES.has(e.cause?.code ?? "") || (err instanceof CliError && / is in use/.test(err.message));
}

/** How often a dashboard that holds still looks at the run, and how long at most (awake time) before it starts anyway. */
const HOLD_POLL_MS = 500;
const HOLD_MAX_MS = 10 * 60 * 1000;

export interface Address { bind: string | undefined; port: number }

export interface CrashGuard {
  /**
   * Goes back when this version keeps stopping; returns when the start may go on. Call it before the database opens:
   * opening it can be what stops a new version. Never throws.
   */
  goBackIfCrashing: (at: Address) => Promise<void>;
  /** The start failed; `reverted` = an old address was put back. */
  startFailed: (err: unknown, reverted: boolean) => void;
}

export interface GuardDeps {
  supervised: boolean;
  run: () => RunDeps;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  steadyAfterMs: number;
  forgetStop: () => void;
}

const realGuard = (): GuardDeps => ({ supervised: isSupervised(), run: () => realRunDeps(true), now: Date.now, sleep: (ms) => Bun.sleep(ms), steadyAfterMs: STEADY_AFTER_MS, forgetStop });

/**
 * Waits for the going-back run `pid`, so no start of the service manager's limit is used up while the helper works. At
 * "ready" startUpdateRun's own watch ends this process; every other end of the run, a dead helper too, returns.
 */
async function holdStill(pid: number, run: RunDeps, d: GuardDeps): Promise<void> {
  for (const held = awakeTimer(d.now, HOLD_POLL_MS); held() < HOLD_MAX_MS; await d.sleep(HOLD_POLL_MS)) {
    const s = currentRun(run);
    if (s && s.pid === pid && !FINAL_PHASES.includes(s.phase)) continue;
    return console.error(`dashboard: starting ${pkg.version} after all; going back ended with: ${s?.error ?? s?.step ?? "no result"}`);
  }
  console.error(`dashboard: starting ${pkg.version} after all; going back took longer than ${HOLD_MAX_MS / 60_000} min`);
}

async function goBack(probeUrl: string, d: GuardDeps): Promise<void> {
  const run = d.run();
  const state = readStarts();
  const live = await liveInfo();
  const facts = { version: pkg.version, live, previous: await readPrevious(), lastRun: run.read() };
  if (!live || !crashVerdict(state, facts, d.now())) return;
  // A run still at work judges this version itself; the one try is kept for after it.
  const active = currentRun(run);
  if ((active && !FINAL_PHASES.includes(active.phase)) || (await run.lockHeld())) return;
  console.log(`dashboard: ${pkg.version} keeps stopping; going back to ${facts.previous!.version}`);
  const { pid } = await startUpdateRun(probeUrl, run, { back: true, crashed: true });
  writeStarts({ ...readStarts(), tried: triedKey(pkg.version, live.at) }); // only now: a run that could not start is tried again
  await holdStill(pid, run, d);
}

function watchStops(startedAt: number): void {
  process.on("exit", (code) => {
    if (ON_PURPOSE_CODES.has(code)) markEnd(startedAt, "purpose");
  });
  for (const signal of STOP_SIGNALS) {
    const onSignal = () => {
      markEnd(startedAt, "purpose");
      process.off(signal, onSignal);
      // Someone else handles it (the dashboard's own Ctrl+C): leave it to them. Else die of it, as without this.
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    // First in line: a `once` listener ahead of us would be gone from the count already.
    process.prependListener(signal, onSignal);
  }
}

/** Records the start: the first thing a dashboard does, before it reads the config. A read-only one and one started by hand record nothing. */
export function startCrashGuard(readOnly: boolean, d: GuardDeps = realGuard()): CrashGuard {
  if (readOnly || !d.supervised) return { goBackIfCrashing: async () => {}, startFailed: () => {} };
  const startedAt = d.now();
  recordStart(pkg.version, startedAt);
  d.forgetStop();
  watchStops(startedAt);
  return {
    goBackIfCrashing: async (at) => {
      try {
        await goBack(probeUrlFor(at.bind, at.port), d);
      } catch (err) {
        console.error(`dashboard: going back from ${pkg.version} did not start: ${(err as Error).message}`);
      }
      setTimeout(() => markEnd(startedAt, "steady"), d.steadyAfterMs).unref(); // holding still is not running steadily
    },
    startFailed: (err, reverted) => {
      if (reverted || addressRefused(err)) markEnd(startedAt, "purpose");
    },
  };
}
