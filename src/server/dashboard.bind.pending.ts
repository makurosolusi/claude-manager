import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHostDir, hostDir } from "../host/host.paths.ts";

// "Apply now" for the dashboard's address and port: a marker file records the old and the new values, a nonce and a
// deadline. The restarted dashboard on the new address must confirm with that nonce before the deadline; otherwise (or
// when it can't start there) the old values are put back (dashboard.bind.revert.ts), so the owner can never lock himself out.

/** How long the new address has to be confirmed, counted from when the new dashboard starts serving. */
export const BIND_CONFIRM_MS = 30_000;
/** The most a change may wait, counted from "Apply now": the restart delay and the first sync must not stretch it forever. */
export const BIND_MAX_WAIT_MS = 120_000;
/** After a revert no new change is accepted for this long: systemd gives up on a service that starts 5 times in 300 s. */
export const BIND_COOLDOWN_MS = 300_000;
/** How long "it went back" stays visible to the Settings page. */
const RESULT_KEEP_MS = 10 * 60_000;

export interface Bind { host: string; port: number }
export interface PendingBind {
  nonce: string;
  previous: Bind;
  next: Bind;
  /** Epoch ms of "Apply now". */
  armedAt: number;
  /** Epoch ms; after it an unconfirmed change is reverted. Moves to serve time + BIND_CONFIRM_MS when the new dashboard serves. */
  deadline: number;
  /** Set once the old values (or the defaults) were put back. */
  result?: "reverted" | "defaults";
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

export const writePending = (p: PendingBind): void => {
  ensureHostDir();
  writeFileSync(markerPath(), JSON.stringify(p), { mode: 0o600 });
};

export const clearPending = (): void => rmSync(markerPath(), { force: true });

/** Records a change that waits for its confirm and returns it (the nonce is the page's proof it reached the new address). */
export function armPending(previous: Bind, next: Bind, now = Date.now()): PendingBind {
  const p: PendingBind = { nonce: crypto.randomUUID(), previous, next, armedAt: now, deadline: now + BIND_CONFIRM_MS };
  writePending(p);
  return p;
}

/**
 * The new dashboard is serving: its 30 s start now, but never past BIND_MAX_WAIT_MS after "Apply now". Returns the
 * marker with its new deadline (already past when the hard bound is), or null when no change waits.
 */
export function startWindow(now = Date.now()): PendingBind | null {
  const p = readPending();
  if (!p || p.result !== undefined) return null;
  const moved = { ...p, deadline: Math.min(now + BIND_CONFIRM_MS, p.armedAt + BIND_MAX_WAIT_MS) };
  writePending(moved);
  return moved;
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

/** Milliseconds a new change is still refused after a revert; 0 when none is. */
export function cooldownLeft(now = Date.now()): number {
  const p = readPending();
  return p?.result !== undefined && p.at !== undefined ? Math.max(0, p.at + BIND_COOLDOWN_MS - now) : 0;
}

export interface PendingView {
  pendingBind: { nonce: string; next: Bind; deadline: number } | null;
  bindReverted: { previous: Bind; attempted: Bind; reason: string } | null;
}

/** What /api/session tells the page: the change waiting for a confirm, and a revert it should report (kept 10 minutes). */
export function pendingView(now = Date.now(), startedAt = performance.timeOrigin): PendingView {
  const p = readPending();
  if (!p) return { pendingBind: null, bindReverted: null };
  if (p.result !== undefined) {
    const fresh = now - (p.at ?? 0) < RESULT_KEEP_MS;
    return { pendingBind: null, bindReverted: fresh ? { previous: p.previous, attempted: p.next, reason: p.reason ?? "" } : null };
  }
  // Only the dashboard that started after the change was armed hands out its nonce: the old one, still running while it
  // exits, must not let its own page "confirm" an address nobody has reached yet.
  return { pendingBind: p.deadline > now && p.armedAt <= startedAt ? { nonce: p.nonce, next: p.next, deadline: p.deadline } : null, bindReverted: null };
}
