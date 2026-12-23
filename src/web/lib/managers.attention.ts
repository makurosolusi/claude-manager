import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "./format.ts";
import { hashHref } from "./hash.route.ts";
import type { NeedsState } from "./needs.store.ts";
import { needsNote } from "./overview.suggest.ts";

const SAY = words(
  { needs: (n: number) => `${n} ${n === 1 ? "needs" : "need"} you`, inTerminal: (n: number) => `${n} waiting in a terminal`, stalled: (n: number) => plural(n, "stalled helper") },
  { needs: (n) => `${fmtInt(n)} menunggu Anda`, inTerminal: (n) => `${fmtInt(n)} menunggu di terminal`, stalled: (n) => `${fmtInt(n)} pembantu macet` },
);

/** An `others` row as GET /api/managers sends it: the server adds the stalled-worker count. */
export type OtherRow = OutsideSession & { stalledWorkers?: number };

export interface AttentionItem { key: string; text: string; href: string }

export const NEEDS_HREF = hashHref("/managers/needs-you");
const managerHref = (id: string) => hashHref(`/managers/${encodeURIComponent(id)}`);

/** Live terminal sessions that run a manager (a dead one is not listed); plain sessions belong to Live sessions. */
export const terminalManagers = (others: readonly OtherRow[], managers: readonly ManagerRow[]): OtherRow[] => {
  const owned = new Set(managers.map((m) => m.id));
  return others.filter((o) => o.kind === "manager" && o.alive && !owned.has(o.sessionId));
};

/**
 * What needs attention, each with the link that gets to it: the one number of the "Needs you" list, then what that list does not hold
 * (terminal sessions, silent workers). Empty = "Nothing needs you", so a list that is not known to be empty says that instead.
 */
export function attentionItems(needs: NeedsState, managers: readonly ManagerRow[], others: readonly OtherRow[]): AttentionItem[] {
  const stalled = terminalManagers(others, managers).filter((o) => (o.stalledWorkers ?? 0) > 0);
  const hostStalled = managers.filter((m) => (m.stalledWorkers ?? 0) > 0);
  const stalledTotal = stalled.reduce((n, o) => n + (o.stalledWorkers ?? 0), 0) + hostStalled.reduce((n, m) => n + (m.stalledWorkers ?? 0), 0);
  const asking = terminalManagers(others, managers).filter((o) => o.status === "waiting");
  const note = needs.count || needs.allClear ? null : needsNote(needs);
  return [
    { key: "needs", n: needs.count, text: SAY().needs, href: NEEDS_HREF },
    { key: "unknown", n: note ? 1 : 0, text: () => note ?? "", href: NEEDS_HREF },
    { key: "terminal", n: asking.length, text: SAY().inTerminal, href: asking[0] ? hashHref(`/sessions/${encodeURIComponent(asking[0].sessionId)}`) : NEEDS_HREF },
    { key: "stalled", n: stalledTotal, text: SAY().stalled, href: stalled[0] ? hashHref(`/sessions/${encodeURIComponent(stalled[0].sessionId)}`) : hostStalled[0] ? managerHref(hostStalled[0].id) : NEEDS_HREF },
  ].filter((i) => i.n > 0).map((i) => ({ key: i.key, text: i.text(i.n), href: i.href }));
}
