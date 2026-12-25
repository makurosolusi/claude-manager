import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { NeedsState } from "./needs.store.ts";
import { isWorking } from "./workspace.sidebar.model.ts";

/** What the tab shows: nothing running, agents working, or the owner is needed (highest priority). */
export type TabMode = "idle" | "working" | "needs" | "unread";
/** Badge colour of a "needs" state: red when something went wrong, amber for an approval or a question. */
export type TabSeverity = "amber" | "red";
export interface TabStatus { mode: TabMode; count: number; severity?: TabSeverity; /** Unread messages, put before the title. */ unread?: number }

/** Counts the tab is derived from: `needs` is the one number of `useNeeds()`, `unread` messages not read yet are never added to it. */
export interface TabState { working: number; needs: number; danger: boolean; unread: number }

/** Pure mapping: what waits on the owner beats unread messages beats working beats idle; something gone wrong makes the badge red. */
export function tabStatus(s: TabState): TabStatus {
  if (s.needs > 0) return { mode: "needs", count: s.needs, severity: s.danger ? "red" : "amber", ...(s.unread ? { unread: s.unread } : {}) };
  if (s.unread) return { mode: "unread", count: s.unread, unread: s.unread };
  if (s.working > 0) return { mode: "working", count: s.working };
  return { mode: "idle", count: 0 };
}

/** The counts from the "Needs you" list, the manager rows (`isWorking` is the sidebar spinner test) and the unread messages. */
export const tabState = (needs: Pick<NeedsState, "count" | "view">, managers: readonly ManagerRow[], unread: number): TabState =>
  ({ working: managers.filter(isWorking).length, needs: needs.count, danger: !!needs.view?.items.some((i) => i.tone === "danger"), unread });

/** Tab title: "! 3 need you · base", "(3) working · base", or the plain base when idle. */
export function titleFor(s: TabStatus, base: string): string {
  const unread = s.unread ? `(${s.unread}) ` : "";
  if (s.mode === "needs") return `${unread}! ${TITLE_SAY().needs(s.count)} · ${base}`;
  if (s.mode === "unread") return `${unread}${base}`;
  if (s.mode === "working") return `(${s.count}) ${TITLE_SAY().working} · ${base}`;
  return base;
}
const TITLE_SAY = words(
  { needs: (n: number) => `${n} ${n === 1 ? "needs" : "need"} you`, working: "working" },
  { needs: (n) => `${n} menunggu Anda`, working: "bekerja" },
);
