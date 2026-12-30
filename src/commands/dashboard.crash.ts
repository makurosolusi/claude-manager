import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { liveInfo } from "../install/live.binary.ts";
import { readPrevious } from "../install/previous.binary.ts";
import { isSupervised, RESTART_EXIT_CODE } from "../service/service.units.ts";
import { crashVerdict, markEnd, readStarts, recordStart, STEADY_AFTER_MS, triedKey, writeStarts } from "../update/update.crash.ts";
import { FINAL_PHASES } from "../update/update.progress.ts";
import { currentRun, probeUrlFor, realRunDeps, type RunDeps, startUpdateRun, UPDATE_EXIT_CODE } from "../update/update.run.ts";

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

export interface CrashGuard {
  /** The start failed; `reverted` = an old address was put back. */
  startFailed: (err: unknown, reverted: boolean) => void;
}

export interface GuardDeps {
  supervised: boolean;
  run: () => RunDeps;
  now: () => number;
  steadyAfterMs: number;
}

const realGuard = (): GuardDeps => ({ supervised: isSupervised(), run: () => realRunDeps(true), now: Date.now, steadyAfterMs: STEADY_AFTER_MS });

async function goBackIfCrashing(probeUrl: string, d: GuardDeps): Promise<void> {
  const run = d.run();
  const state = readStarts();
  const live = await liveInfo();
  const facts = { version: pkg.version, live, previous: await readPrevious(), lastRun: run.read() };
  if (!live || !crashVerdict(state, facts, d.now())) return;
  // A run still at work judges this version itself; the one try is kept for after it.
  const active = currentRun(run);
  if ((active && !FINAL_PHASES.includes(active.phase)) || (await run.lockHeld())) return;
  writeStarts({ ...state, tried: triedKey(pkg.version, live.at) });
  console.log(`dashboard: ${pkg.version} keeps stopping; going back to ${facts.previous!.version}`);
  await startUpdateRun(probeUrl, run, { back: true, crashed: true });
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

/** Call before the database opens. A read-only dashboard and one started by hand record nothing. */
export async function startCrashGuard(at: { bind: string | undefined; port: number; readOnly: boolean }, d: GuardDeps = realGuard()): Promise<CrashGuard> {
  if (at.readOnly || !d.supervised) return { startFailed: () => {} };
  const startedAt = d.now();
  recordStart(pkg.version, startedAt);
  watchStops(startedAt);
  setTimeout(() => markEnd(startedAt, "steady"), d.steadyAfterMs).unref();
  try {
    await goBackIfCrashing(probeUrlFor(at.bind, at.port), d);
  } catch (err) {
    console.error(`dashboard: going back from ${pkg.version} did not start: ${(err as Error).message}`);
  }
  return {
    startFailed: (err, reverted) => {
      if (reverted || addressRefused(err)) markEnd(startedAt, "purpose");
    },
  };
}
