import { KILL_GRACE_MS } from "./nodes.ssh.ts";

// Shared by the node stream supervisor and the remotes tunnel supervisor: killing an ssh child, and the tick that spots a laptop wake.

/** Timer seam: schedules `fn` once and returns its canceller. */
export type SetTimer = (fn: () => void, ms: number) => () => void;
/** The part of a child process that killing needs. */
export interface Killable { exited: Promise<number>; kill(sig?: NodeJS.Signals): void }

/** TERM now, KILL after the grace; `flush` sends every pending KILL at once (dispose: a KILL timer would die with the host). */
export function childKiller(setTimer: SetTimer, log: (line: string) => void): { kill(c: Killable, label: string): void; flush(): void } {
  /** Pending KILLs (TERM already sent); each cancels its own timer. */
  const pending = new Set<() => void>();
  return {
    kill(c, label) {
      try { c.kill("SIGTERM"); } catch (err) { log(`${label}: TERM failed: ${(err as Error).message}`); }
      let cancel = () => {};
      const hardKill = () => { cancel(); pending.delete(hardKill); try { c.kill("SIGKILL"); } catch (err) { log(`${label}: KILL failed: ${(err as Error).message}`); } };
      cancel = setTimer(hardKill, KILL_GRACE_MS);
      pending.add(hardKill);
      const done = () => { cancel(); pending.delete(hardKill); };
      void c.exited.then(done, done);
    },
    flush() { for (const hardKill of [...pending]) hardKill(); },
  };
}

/** Options of `startTicker`. */
export interface TickerOpts {
  now: () => number;
  setTimer: SetTimer;
  log: (line: string) => void;
  /** Names the ticker in the failure log line. */
  label: string;
  intervalMs: number;
  /** A wall-clock gap between ticks larger than this means the laptop slept. */
  wakeGapMs: number;
  /** Runs before `onTick` on the first tick after a sleep. */
  onWake: () => void;
  onTick: () => void;
}

/** Runs `onTick` now and every `intervalMs`, calling `onWake` first when the clock jumped (sleep); a throwing tick is logged, never stops the next. Returns the stopper. */
export function startTicker(o: TickerOpts): () => void {
  let last = o.now();
  let stopped = false;
  let cancel: () => void = () => {};
  const tick = () => {
    if (stopped) return;
    try {
      const t = o.now();
      const slept = t - last > o.wakeGapMs;
      last = t;
      if (slept) o.onWake();
      o.onTick();
    } catch (err) {
      o.log(`${o.label} tick failed: ${(err as Error).message}`);
    } finally {
      if (!stopped) cancel = o.setTimer(tick, o.intervalMs);
    }
  };
  tick();
  return () => { stopped = true; cancel(); };
}
