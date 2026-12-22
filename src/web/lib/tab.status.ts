import type { ManagerRow } from "../../server/managers.types.ts";
import type { InboxItem } from "./managers.inbox.ts";
import { calmError, managerStatus } from "./managers.status.ts";
import { isWorking } from "./workspace.sidebar.model.ts";

/** What the tab shows: nothing running, agents working, or the owner is needed (highest priority). */
export type TabMode = "idle" | "working" | "needs" | "unread";
/** Badge colour of a "needs" state: red for an error, amber for an approval or a question. */
export type TabSeverity = "amber" | "red";
export interface TabStatus { mode: TabMode; count: number; severity?: TabSeverity; /** Unread messages, put before the title. */ unread?: number }

/** Counts the tab is derived from; `messages` are friends' messages waiting for review, `unread` messages not read yet (none when left out). */
export interface TabState { working: number; approvals: number; questions: number; errors: number; messages?: number; unread?: number }

/** A crash older than this no longer turns the tab red (the managers page still lists it). */
export const RECENT_CRASH_MS = 24 * 3_600_000;

/** Red-worthy errors, as the Needs-attention list counts them (managers.attention.ts: crashed or crash-loop) limited to recent ones, plus a failed last turn (managers.status.ts "stuck" with `lastTurnOk === false`). */
export function isTabError(m: ManagerRow, now: number): boolean {
  const key = managerStatus(m, now, m.workers ?? 0).key;
  if (key === "stuck") return m.lastTurnOk === false && !!m.lastError && !calmError(m.lastError);
  if (key !== "crashed" && key !== "crash-loop") return false;
  const at = Date.parse(m.exit?.at ?? m.lastEventAt ?? m.createdAt);
  return Number.isFinite(at) && now - at <= RECENT_CRASH_MS;
}

/** Pure mapping: needs (approvals + questions + errors + messages waiting for review) beats unread messages beats working beats idle; any error makes the badge red. */
export function tabStatus(s: TabState): TabStatus {
  const needs = s.approvals + s.questions + s.errors + (s.messages ?? 0);
  if (needs > 0) return { mode: "needs", count: needs, severity: s.errors > 0 ? "red" : "amber", ...(s.unread ? { unread: s.unread } : {}) };
  if (s.unread) return { mode: "unread", count: s.unread, unread: s.unread };
  if (s.working > 0) return { mode: "working", count: s.working };
  return { mode: "idle", count: 0 };
}

/** Counts from the Needs-you inbox items, the manager rows (`isWorking` is the sidebar spinner test) and the messages waiting for review. A manager counts once: an erroring one is not also working, nor an approval or question. */
export function tabState(inbox: readonly InboxItem[], managers: readonly ManagerRow[], now: number, messages = 0, unread = 0): TabState {
  const errored = new Set(managers.filter((m) => isTabError(m, now)).map((m) => m.id));
  const open = inbox.filter((i) => !(i.managerId && errored.has(i.managerId)));
  return {
    working: managers.filter((m) => !errored.has(m.id) && isWorking(m)).length,
    approvals: open.filter((i) => i.kind !== "manager").length,
    questions: open.filter((i) => i.kind === "manager").length,
    errors: errored.size,
    ...(messages > 0 ? { messages } : {}),
    ...(unread > 0 ? { unread } : {}),
  };
}

/** Tab title: "! Needs you · base", "(3) working · base", or the plain base when idle. */
export function titleFor(s: TabStatus, base: string): string {
  const unread = s.unread ? `(${s.unread}) ` : "";
  if (s.mode === "needs") return `${unread}! Needs you · ${base}`;
  if (s.mode === "unread") return `${unread}${base}`;
  if (s.mode === "working") return `(${s.count}) working · ${base}`;
  return base;
}
