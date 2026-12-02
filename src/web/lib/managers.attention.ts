import type { Approval } from "../../host/approvals.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { PolicyRequest } from "../../policy/policy.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { plural } from "./format.ts";
import { hashHref } from "./hash.route.ts";
import { managerStatus } from "./managers.status.ts";
import { needsYou } from "./managers.inbox.ts";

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

/** What needs the owner now, each with the link that gets to it; empty = "Nothing needs you". */
export function attentionItems(approvals: readonly Approval[], requests: readonly PolicyRequest[], managers: readonly ManagerRow[], others: readonly OtherRow[], now: number): AttentionItem[] {
  const inbox = needsYou(approvals, requests, managers);
  const count = (kind: string) => inbox.filter((i) => i.kind === kind).length;
  const stalled = terminalManagers(others, managers).filter((o) => (o.stalledWorkers ?? 0) > 0);
  const hostStalled = managers.filter((m) => (m.stalledWorkers ?? 0) > 0);
  const stalledTotal = stalled.reduce((n, o) => n + (o.stalledWorkers ?? 0), 0) + hostStalled.reduce((n, m) => n + (m.stalledWorkers ?? 0), 0);
  const crashed = managers.filter((m) => ["crashed", "crash-loop"].includes(managerStatus(m, now).key));
  const asking = terminalManagers(others, managers).filter((o) => o.status === "waiting");
  const items: AttentionItem[] = [
    { key: "approvals", n: count("approval"), text: (n: number) => plural(n, "approval"), href: NEEDS_HREF },
    { key: "policy", n: count("policy"), text: (n: number) => plural(n, "policy request"), href: NEEDS_HREF },
    { key: "answers", n: count("manager"), text: (n: number) => `${n} waiting for an answer`, href: NEEDS_HREF },
    { key: "terminal", n: asking.length, text: (n: number) => `${n} waiting in a terminal`, href: asking[0] ? hashHref(`/sessions/${encodeURIComponent(asking[0].sessionId)}`) : NEEDS_HREF },
    { key: "stalled", n: stalledTotal, text: (n: number) => plural(n, "stalled worker"), href: stalled[0] ? hashHref(`/sessions/${encodeURIComponent(stalled[0].sessionId)}`) : hostStalled[0] ? managerHref(hostStalled[0].id) : NEEDS_HREF },
    { key: "crashed", n: crashed.length, text: (n: number) => `${n} crashed`, href: crashed[0] ? managerHref(crashed[0].id) : NEEDS_HREF },
  ].filter((i) => i.n > 0).map((i) => ({ key: i.key, text: i.text(i.n), href: i.href }));
  return items;
}
