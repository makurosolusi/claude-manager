import type { ManagerRow } from "../../server/managers.types.ts";
import type { InboxItem } from "./managers.inbox.ts";
import { managerStatus } from "./managers.status.ts";
import { isWorking } from "./workspace.sidebar.model.ts";

/** What the tab shows: nothing running, agents working, or the owner is needed (highest priority). */
export type TabMode = "idle" | "working" | "needs";
/** Badge colour of a "needs" state: red for an error, amber for an approval or a question. */
export type TabSeverity = "amber" | "red";
export interface TabStatus { mode: TabMode; count: number; severity?: TabSeverity }

/** Counts the tab is derived from. */
export interface TabState { working: number; approvals: number; questions: number; errors: number }

const ERROR_KEYS = new Set(["crashed", "crash-loop", "stuck"]);

/** Pure mapping: needs (approvals + questions + errors) beats working beats idle; any error makes the badge red. */
export function tabStatus(s: TabState): TabStatus {
  const needs = s.approvals + s.questions + s.errors;
  if (needs > 0) return { mode: "needs", count: needs, severity: s.errors > 0 ? "red" : "amber" };
  if (s.working > 0) return { mode: "working", count: s.working };
  return { mode: "idle", count: 0 };
}

/** Counts from the same sources as the sidebar: the Needs-you inbox items and the manager rows (`isWorking` is the sidebar spinner test). */
export function tabState(inbox: readonly InboxItem[], managers: readonly ManagerRow[], now: number): TabState {
  const errored = new Set(managers.filter((m) => ERROR_KEYS.has(managerStatus(m, now, m.workers ?? 0).key)).map((m) => m.id));
  return {
    working: managers.filter((m) => !errored.has(m.id) && isWorking(m)).length,
    approvals: inbox.filter((i) => i.kind !== "manager").length,
    questions: inbox.filter((i) => i.kind === "manager" && !errored.has(i.id)).length,
    errors: errored.size,
  };
}

/** Tab title: "! Needs you · base", "(3) working · base", or the plain base when idle. */
export function titleFor(s: TabStatus, base: string): string {
  if (s.mode === "needs") return `! Needs you · ${base}`;
  if (s.mode === "working") return `(${s.count}) working · ${base}`;
  return base;
}
