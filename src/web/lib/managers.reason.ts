import type { HealthItem } from "../../server/managers.types.ts";
import { isLoopbackHost } from "@/components/devices.pair.tsx";
import { doingTheWork, SELF_WORK_TIP, type SelfWork } from "./selfwork.ts";
import type { RowStatus } from "./managers.status.ts";

export interface Reason {
  text: string;
  tone: "danger" | "warning" | "muted";
  /** Tooltip with the longer explanation. */
  tip?: string;
  /** The one button next to the text (a health warning's own action). */
  action?: { label: string; verb: string; args: Record<string, unknown>; href?: string };
}

/** The Update Claude Code action only on the computer running the dashboard (a paired phone is refused by the server). */
const local = () => typeof location === "undefined" || isLoopbackHost(location.hostname);
const actionOf = (w: HealthItem): Reason["action"] => (w.primaryAction.verb === "claude.update" && !local() ? undefined : { label: w.primaryAction.label, verb: w.primaryAction.verb, args: w.primaryAction.args, ...(w.link && "href" in w.link ? { href: w.link.href } : {}) });

/**
 * The line under the status badge. A failed state (crashed, folder missing) speaks first, then a health warning, then the
 * "doing the work itself" signal on a live manager, then the state's own reason.
 */
export function reasonOf(s: RowStatus, warn?: HealthItem, work?: SelfWork): Reason | null {
  const live = s.key === "working" || s.key === "idle" || s.key === "needs_you" || s.key === "stuck";
  if (s.tone === "danger" && s.reason) return { text: s.reason, tone: "danger", ...(warn ? { action: actionOf(warn) } : {}) };
  if (warn) return { text: warn.message, tone: warn.severity === "error" ? "danger" : "warning", action: actionOf(warn) };
  if (live && work && doingTheWork(work)) return { text: "Doing the work itself", tone: "warning", tip: SELF_WORK_TIP };
  return s.reason ? { text: s.reason, tone: s.tone === "warning" ? "warning" : "muted" } : null;
}
