import type { RowStatus } from "./managers.status.ts";
import { stepLabel } from "./browser.labels.ts";
import { fmtDuration, fmtRelative } from "./format.ts";
import type { BrowserSession } from "./browser.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { open: "Open", working: "Working", idle: (age: string) => `Idle ${age}` },
  { open: "Terbuka", working: "Bekerja", idle: (age) => `Diam ${age}` },
);

// What the agent in a session is doing, from the steps the server counted (its ledger): the one source of the status
// pill, so the tile, the stage and the stream never disagree about "working" and "idle".

/** A step this recent means the agent is acting now. */
export const ACTING_MS = 15_000;

type Active = Partial<Pick<BrowserSession, "createdAt" | "signals">>;

/**
 * "Working" while steps come in, otherwise "Idle 40s" since the last one. Without step counts (the plain list, before the
 * server's first push reaches this page) nothing is known about the agent, so the pill only says the browser is "Open".
 */
export function activityStatus(s: Active, now: number): RowStatus {
  if (!s.signals) return { key: "idle", label: SAY().open, tone: "neutral" };
  const since = s.signals.lastStepAt ?? s.createdAt ?? now;
  const age = Math.max(0, now - since);
  if (s.signals.lastStepAt !== null && age <= ACTING_MS) return { key: "working", label: SAY().working, tone: "success" };
  return { key: "idle", label: SAY().idle(fmtDuration(age)), tone: "neutral" };
}

/** "Read the page · 5m ago" in the owner's language, or the bare action when there is no step time; "" for neither. */
export function lastStepText(s: Pick<BrowserSession, "lastAction" | "signals">, now: number): string {
  const at = s.signals?.lastStepAt;
  const action = s.lastAction ? stepLabel({ verb: s.lastAction, result: "ok", target: "" }) : "";
  return [action, at ? fmtRelative(new Date(at).toISOString(), now) : ""].filter(Boolean).join(" · ");
}
