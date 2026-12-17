import type { Control } from "./browser.types.ts";
import type { LedgerRow } from "./browser.ledger.ts";

// What the owner should look at in a browser session, computed on the server from its ledger rows (counts only, no
// text) so every screen shows the same badges. The thresholds live here and nowhere else.

/** The agent has control and has run no step for this long: it may be stuck. */
export const IDLE_MS = 120_000;
/** The page has been blank (about:blank or no address) for this long. */
export const BLANK_MS = 15_000;

export type Anomaly = "errors" | "network" | "loop" | "blank" | "idle";

export interface SessionSignals {
  steps: number;
  lastStepAt: number | null;
  /** Failed requests and uncaught page errors seen in all steps so far. */
  net: number;
  pageErr: number;
  /** Loop refusals since the last step that changed the page, and when the last one was. */
  loop: number;
  loopAt: number | null;
  /** Since when the page has been blank; null while it is not. */
  blankSince: number | null;
}

export const emptySignals = (): SessionSignals => ({ steps: 0, lastStepAt: null, net: 0, pageErr: 0, loop: 0, loopAt: null, blankSince: null });

/** The signals after one more ledger row; the input is not changed. */
export function foldSignals(s: SessionSignals, row: LedgerRow): SessionSignals {
  const next = { ...s, steps: s.steps + 1, lastStepAt: row.ts, net: s.net + (row.net ?? 0), pageErr: s.pageErr + (row.pageErr ?? 0) };
  if (row.loop) return { ...next, loop: s.loop + 1, loopAt: row.ts };
  if (row.result === "ok" && row.change !== undefined && row.change !== "unchanged") next.loop = 0;
  return next;
}

/** True for the address of a page that shows nothing yet (a stored address is host+path, so about:blank reads "blank"). */
export const isBlankUrl = (url: string): boolean => url === "" || url === "about:blank" || url === "blank";

export interface AnomalyContext {
  now: number;
  control: Control;
  /** The agent asked for the owner: it is waiting, not stuck. */
  needsYou: boolean;
  /** When the session was opened: the idle clock before its first step. */
  createdAt: number;
}

/** The badges a session shows now. */
export function anomaliesOf(s: SessionSignals, c: AnomalyContext): Anomaly[] {
  const out: Anomaly[] = [];
  if (s.pageErr > 0) out.push("errors");
  if (s.net > 0) out.push("network");
  if (s.loop > 0) out.push("loop");
  if (s.blankSince !== null && c.now - s.blankSince >= BLANK_MS) out.push("blank");
  if (c.control === "agent" && !c.needsYou && c.now - (s.lastStepAt ?? c.createdAt) > IDLE_MS) out.push("idle");
  return out;
}
