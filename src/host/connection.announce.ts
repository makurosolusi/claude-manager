import { appendHistory } from "../claude/connections.history.ts";
import type { ConnRef, ConnSwitchEvent } from "../claude/connections.types.ts";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { appendReport } from "../nodes/nodes.outbox.ts";
import { readRole } from "../nodes/nodes.role.ts";

// Every failover is visible (owner addendum): one history line, a notification and, on a node, a report to its
// principal. Names and masked fingerprints only, never a token value. The history file itself is src/claude/connections.history.ts.

const ref = (r: ConnRef | null) => (r ? `${r.name} ${r.fp ?? ""}`.trim() : "none");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const workerCount = (w: ConnSwitchEvent["workers"]) => (typeof w === "number" ? w : w.length);

/** The one-line text of a notification or report title. */
export function announceTitle(ev: ConnSwitchEvent): string {
  const moved = `${plural(ev.managers.length, "manager")}, ${plural(workerCount(ev.workers), "worker")}`;
  if (ev.kind === "all-exhausted" && ev.cause === "refused") return `Claude connection ${ref(ev.from)} refused the request and no other is free; chats wait · ${moved}`;
  switch (ev.kind) {
    case "dead": return `Claude connection ${ref(ev.from)} ${ev.cause === "billing" ? "has no balance left" : `rejected (${ev.cause})`}; ${ev.to ? `switched to ${ref(ev.to)}` : "no other connection"} · ${moved}`;
    case "all-exhausted": return `Every Claude connection is exhausted (last: ${ref(ev.from)}, ${ev.cause}); chats wait · ${moved}`;
    case "back-to-primary": return `Claude connection back to ${ref(ev.to)} (from ${ref(ev.from)})`;
    case "owner-pick": return `Claude connection set to ${ref(ev.to)} by the owner (from ${ref(ev.from)})`;
    default: return `Claude connection switched ${ref(ev.from)} → ${ref(ev.to)} (${ev.cause}) · ${moved}`;
  }
}

/** On a node only: files the event as a report for its principal (alert when chats stop, progress otherwise). False off a node. */
export function reportOnNode(ev: ConnSwitchEvent): boolean {
  const managers = ev.managers.length ? `managers: ${ev.managers.join(", ")}` : "managers: none";
  const body = `${ev.at} on ${ev.host}\nfrom: ${ref(ev.from)}\nto: ${ref(ev.to)}\ncause: ${ev.cause}\n${managers}\nworkers: ${workerCount(ev.workers)}`;
  return reportTextOnNode(ev.kind === "dead" || ev.kind === "all-exhausted" ? "alert" : "progress", announceTitle(ev), body);
}

/** The project label of host-level reports (connection outages), the same one `ownerAlert` uses on the laptop. */
export const HOST_REPORT_PROJECT = "connections";

/** On a node only: files one report for its principal. False off a node. */
export function reportTextOnNode(kind: "alert" | "progress" | "done", title: string, body: string, project = HOST_REPORT_PROJECT): boolean {
  if (!readRole()) return false;
  const db = openNodesDb();
  try {
    // A host-level report belongs to no manager's project: the explicit label keeps its Telegram prefix "<machine> · <label>".
    appendReport(db, { kind, title, body, project });
    return true;
  } finally {
    db.close();
  }
}

/**
 * For host alerts that file no report of their own: when `ownerAlert` answered "node" (it sends nothing there), files one.
 * "refused" when that failed, so a caller that marks the owner as told tries again. `news` is filed as done: an app alert
 * of kind alert counts as an emergency (telegram.milestone.ts).
 */
export function fileOnNode(result: string | undefined, title: string, body: string, log: (line: string) => void, news = false): string | undefined {
  if (result !== "node") return result;
  try {
    reportTextOnNode(news ? "done" : "alert", title, body, "host");
    return result;
  } catch (err) {
    log(`host alert "${title}" not filed as a report: ${err instanceof Error ? err.message : String(err)}`);
    return "refused";
  }
}

export interface AnnounceDeps {
  /** Runs the notify command (kind "connection") with this title. */
  notify: (title: string) => void;
  log: (line: string) => void;
  /** Defaults to `appendHistory` and `reportOnNode` (tests replace them). */
  history?: (ev: ConnSwitchEvent) => void;
  report?: (ev: ConnSwitchEvent) => boolean;
}

/** History line, notification and node report for one event; each step's failure is logged and the others still run. */
export function announce(ev: ConnSwitchEvent, d: AnnounceDeps): void {
  const step = (what: string, fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      d.log(`connection ${ev.kind}: ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  step("writing the history line", () => (d.history ?? appendHistory)(ev));
  step("notifying", () => d.notify(announceTitle(ev)));
  step("reporting to the principal", () => (d.report ?? reportOnNode)(ev));
  d.log(announceTitle(ev));
}
