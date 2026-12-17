import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { ensureHostDir, hostDir } from "../host/host.paths.ts";
import { RESTART_EXIT_CODE } from "../service/service.units.ts";

// "Apply now" for the dashboard's address and port: a marker file records the old and the new values, a nonce and a
// deadline. The restarted dashboard on the new address must confirm with that nonce before the deadline; otherwise (or
// when it can't start there) the old values are put back, so the owner can never lock himself out.

/** How long the new address has to be confirmed by the page that opened it. */
export const BIND_CONFIRM_MS = 30_000;
/** How long "it went back" stays visible to the Settings page. */
const RESULT_KEEP_MS = 10 * 60_000;

export interface Bind { host: string; port: number }
export interface PendingBind {
  nonce: string;
  previous: Bind;
  next: Bind;
  /** Epoch ms; after it an unconfirmed change is reverted. */
  deadline: number;
  /** Set once the old values were put back. */
  result?: "reverted";
  reason?: string;
  at?: number;
}

const markerPath = () => join(hostDir(), "dashboard-bind.json");

/** The marker, or null when none (or an unreadable one: that is logged and removed, it must not block the dashboard). */
export function readPending(): PendingBind | null {
  let text: string;
  try {
    text = readFileSync(markerPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the dashboard address marker ${markerPath()} failed: ${(err as Error).message}`, { cause: err });
  }
  try {
    return JSON.parse(text) as PendingBind;
  } catch (err) {
    console.warn(`dashboard: removed an unreadable address marker: ${(err as Error).message}`);
    clearPending();
    return null;
  }
}

const write = (p: PendingBind): void => {
  ensureHostDir();
  writeFileSync(markerPath(), JSON.stringify(p), { mode: 0o600 });
};

export const clearPending = (): void => rmSync(markerPath(), { force: true });

/** Records a change that waits for its confirm and returns it (the nonce is the page's proof it reached the new address). */
export function armPending(previous: Bind, next: Bind, now = Date.now()): PendingBind {
  const p: PendingBind = { nonce: crypto.randomUUID(), previous, next, deadline: now + BIND_CONFIRM_MS };
  write(p);
  return p;
}

/** A change still waiting for its confirm (not reverted, deadline not passed), else null. */
export function livePending(now = Date.now()): PendingBind | null {
  const p = readPending();
  return p && p.result === undefined && p.deadline > now ? p : null;
}

/** Accepts the confirm of the pending change only: the nonce must match and the deadline not have passed. */
export function confirmPending(nonce: unknown, now = Date.now()): boolean {
  const p = livePending(now);
  if (!p || typeof nonce !== "string" || nonce !== p.nonce) return false;
  clearPending();
  return true;
}

/** Puts the old values back through the settings (so the config file and its audit stay the one truth) and leaves the "reverted" note. */
export async function revertPending(db: Database, reason: string, now = Date.now()): Promise<void> {
  const p = readPending();
  if (!p || p.result !== undefined) return;
  const { changeSetting } = await import("../control/config.change.ts"); // lazy: it reaches the whole route table
  const caller = { agent: false, id: null, by: "dashboard" } as const;
  try {
    await changeSetting("dashboardHost", { value: p.previous.host }, { db, caller, dryRun: false });
    await changeSetting("dashboardPort", { value: p.previous.port }, { db, caller, dryRun: false });
  } catch (err) {
    throw new Error(`could not put the dashboard address back to ${p.previous.host}:${p.previous.port}: ${(err as Error).message}`, { cause: err });
  }
  write({ ...p, result: "reverted", reason, at: now });
}

/** What /api/session tells the page: the change waiting for a confirm, and a revert it should report (kept 10 minutes). */
export function pendingView(now = Date.now(), startedAt = performance.timeOrigin): { pendingBind: { nonce: string; next: Bind; deadline: number } | null; bindReverted: { previous: Bind; attempted: Bind; reason: string } | null } {
  const p = readPending();
  if (!p) return { pendingBind: null, bindReverted: null };
  if (p.result === "reverted") {
    const fresh = now - (p.at ?? 0) < RESULT_KEEP_MS;
    return { pendingBind: null, bindReverted: fresh ? { previous: p.previous, attempted: p.next, reason: p.reason ?? "" } : null };
  }
  // Only the dashboard that started after the change was armed hands out its nonce: the old one, still running while it
  // exits, must not let its own page "confirm" an address nobody has reached yet.
  const armedAt = p.deadline - BIND_CONFIRM_MS;
  return { pendingBind: p.deadline > now && armedAt <= startedAt ? { nonce: p.nonce, next: p.next, deadline: p.deadline } : null, bindReverted: null };
}

/** What the dashboard process needs around its start; tests pass fakes. */
export interface WatchDeps { exit: (code: number) => void; setTimer: (fn: () => void, ms: number) => () => void; now: () => number }

const realWatch: WatchDeps = {
  exit: (c) => process.exit(c),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  now: Date.now,
};

/**
 * The dashboard started with a change waiting: when no confirm removed the marker by its deadline, revert and exit 75 so
 * the supervisor starts it on the old values. Returns a function that cancels the timer (a normal stop).
 */
export function watchPending(db: Database, d: WatchDeps = realWatch): () => void {
  const p = readPending(); // a deadline already past (the dashboard died while waiting) reverts at once
  if (!p || p.result !== undefined) return () => {};
  return d.setTimer(() => {
    const still = readPending();
    if (!still || still.nonce !== p.nonce || still.result !== undefined) return; // confirmed
    revertPending(db, "the new address was not confirmed in time", d.now()).then(
      () => d.exit(RESTART_EXIT_CODE),
      (err: unknown) => console.error(`dashboard: ${(err as Error).message}`),
    );
  }, Math.max(0, p.deadline - d.now()));
}

/** The dashboard could not start while a change waits: revert it. True when it did (the caller exits 75), false when nothing was pending. */
export async function revertOnStartFailure(db: Database, startError: Error): Promise<boolean> {
  const p = readPending();
  if (!p || p.result !== undefined) return false;
  await revertPending(db, `the dashboard could not start there: ${startError.message}`);
  return true;
}
