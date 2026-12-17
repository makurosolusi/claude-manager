import type { Database } from "bun:sqlite";
import { isSupervised, RESTART_EXIT_CODE, SYSTEMD_UNIT } from "../service/service.units.ts";
import { clearPending, readPending, startWindow, writePending } from "./dashboard.bind.pending.ts";

// Putting the dashboard's old address back: retried, with the defaults (loopback, default port) as the last resort, and
// the marker removed when even that fails, so a failing revert can't make the dashboard exit and restart forever.

const RETRIES = 3;
const RETRY_WAIT_MS = 300;
const RESET_FAILED_TIMEOUT_MS = 5000;

/** What a revert touches; tests replace it. `value` null = the setting's default. */
export const revertDeps = {
  apply: async (db: Database, key: "dashboardHost" | "dashboardPort", value: string | number | null): Promise<void> => {
    const { changeSetting } = await import("../control/config.change.ts"); // lazy: it reaches the whole route table
    await changeSetting(key, value === null ? null : { value }, { db, caller: { agent: false, id: null, by: "dashboard" }, dryRun: false });
  },
  sleep: (ms: number) => Bun.sleep(ms),
  /** Linux: a revert is one more start in systemd's 5-per-300-s budget, so clear the counter (best effort). */
  resetFailed: async (): Promise<void> => {
    if (process.platform !== "linux" || !isSupervised()) return;
    const proc = Bun.spawn(["systemctl", "--user", "reset-failed", SYSTEMD_UNIT], { stdout: "ignore", stderr: "pipe", timeout: RESET_FAILED_TIMEOUT_MS });
    const code = await proc.exited;
    if (code === 0) console.log(`dashboard: systemctl reset-failed ${SYSTEMD_UNIT}: ok`);
    else console.warn(`dashboard: systemctl reset-failed ${SYSTEMD_UNIT} exited ${code}: ${(await new Response(proc.stderr).text()).trim()}`);
  },
};

async function applyBoth(db: Database, host: string | null, port: number | null): Promise<void> {
  await revertDeps.apply(db, "dashboardHost", host);
  await revertDeps.apply(db, "dashboardPort", port);
}

/** Retries `fn` a few times; the last failure is thrown with its context. */
async function retried(what: string, fn: () => Promise<void>): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      console.warn(`dashboard: ${what} failed (try ${i} of ${RETRIES}): ${(err as Error).message}`);
      if (i >= RETRIES) throw new Error(`${what}: ${(err as Error).message}`, { cause: err });
      await revertDeps.sleep(RETRY_WAIT_MS);
    }
  }
}

export type RevertOutcome = "reverted" | "defaults" | "failed" | "none";

/**
 * Puts the old values back through the settings (so config.json and its audit stay the one truth). When that keeps
 * failing, the defaults are tried; when that fails too, the marker is removed (it would revert again on every start)
 * and the failure is logged. Never throws.
 */
export async function revertPending(db: Database, reason: string, now = Date.now()): Promise<RevertOutcome> {
  const p = readPending();
  if (!p || p.result !== undefined) return "none";
  let outcome: RevertOutcome = "reverted";
  let note = reason;
  try {
    await retried(`putting the dashboard address back to ${p.previous.host}:${p.previous.port}`, () => applyBoth(db, p.previous.host, p.previous.port));
  } catch (err) {
    console.error(`dashboard: ${(err as Error).message}; trying the defaults`);
    try {
      await retried("resetting the dashboard address to the defaults", () => applyBoth(db, null, null));
      outcome = "defaults";
      note = `${reason}; the old address could not be restored, so the defaults (loopback, default port) are back`;
    } catch (again) {
      console.error(`dashboard: ${(again as Error).message}; the saved address is left as it is`);
      clearPending();
      return "failed";
    }
  }
  writePending({ ...p, result: outcome, reason: note, at: now });
  await revertDeps.resetFailed().catch((err: unknown) => console.warn(`dashboard: reset-failed did not run: ${(err as Error).message}`));
  return outcome;
}

/** What the dashboard process needs around its start; tests pass fakes. */
export interface WatchDeps { exit: (code: number) => void; setTimer: (fn: () => void, ms: number) => () => void; now: () => number; supervised: () => boolean }

const realWatch: WatchDeps = {
  exit: (c) => process.exit(c),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  now: Date.now,
  supervised: () => isSupervised(),
};

/**
 * The dashboard is serving with a change waiting: its 30 s start now (startWindow). When no confirm removed the marker
 * by then, revert, and exit 75 so the supervisor starts it on the old values; a dashboard started by hand reverts
 * but keeps running. Returns a function that cancels the timer (a normal stop).
 */
export function watchPending(db: Database, d: WatchDeps = realWatch): () => void {
  const p = startWindow(d.now());
  if (!p) return () => {};
  return d.setTimer(() => {
    const still = readPending();
    if (!still || still.nonce !== p.nonce || still.result !== undefined) return; // confirmed
    void revertPending(db, "the new address was not confirmed in time", d.now()).then(() => { if (d.supervised()) d.exit(RESTART_EXIT_CODE); });
  }, Math.max(0, p.deadline - d.now()));
}

/** The dashboard could not start while a change waits: revert it. True when something was pending (the caller then exits 75 if supervised). */
export async function revertOnStartFailure(db: Database, startError: Error): Promise<boolean> {
  const p = readPending();
  if (!p || p.result !== undefined) return false;
  await revertPending(db, `the dashboard could not start there: ${startError.message}`);
  return true;
}
