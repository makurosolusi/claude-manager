import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

/** One waiting item; `gone` marks one that left the pending list while the page was open (it stays as a collapsed line). */
export type Pending = ({ kind: "approval"; at: string; approval: Approval } | { kind: "policy"; at: string; request: RequestView }) & { gone?: boolean };
export interface NeedsGroup { managerId: string | null; items: Pending[] }

const byAge = (a: Pending, b: Pending) => Date.parse(a.at) - Date.parse(b.at);
export const pendingId = (p: Pending): string => (p.kind === "approval" ? p.approval.id : p.request.id);

/**
 * Pending approvals and policy requests grouped per manager (requests without one form the last group); oldest first everywhere.
 * Items in `earlier` (what this page showed before) that are no longer pending stay, flagged `gone`, so an answered card can collapse instead of vanishing.
 */
export function groupPending(approvals: readonly Approval[], requests: readonly RequestView[], earlier: readonly Pending[] = []): NeedsGroup[] {
  const now: Pending[] = [
    ...approvals.filter((a) => a.status === "pending").map((approval): Pending => ({ kind: "approval", at: approval.createdAt, approval })),
    ...requests.filter((r) => r.status === "pending").map((request): Pending => ({ kind: "policy", at: request.createdAt, request })),
  ];
  const ids = new Set(now.map(pendingId));
  const items = [...now, ...earlier.filter((p) => !ids.has(pendingId(p))).map((p): Pending => ({ ...p, gone: true }))].sort(byAge);
  const groups = new Map<string | null, Pending[]>();
  for (const it of items) {
    const key = it.kind === "approval" ? it.approval.managerId : (it.request.managerId ?? null);
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  // Map keeps first-insertion order = the group whose oldest item is oldest; the manager-less group goes last.
  return [...groups].map(([managerId, list]) => ({ managerId, items: list })).sort((a, b) => Number(a.managerId === null) - Number(b.managerId === null));
}

/** Policy requests of one manager filed less than this apart form one burst (the host sends one notification per burst, too). */
export const BURST_MS = 2 * 60_000;

/** Splits `items` (any order) into runs where each item is at most `gapMs` after the previous one; every run is oldest first. */
export function burstsOf<T extends { at: string }>(items: readonly T[], gapMs: number = BURST_MS): T[][] {
  const out: T[][] = [];
  for (const it of [...items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const run = out.at(-1);
    if (run && Date.parse(it.at) - Date.parse(run.at(-1)!.at) <= gapMs) run.push(it);
    else out.push([it]);
  }
  return out;
}

/** One card slot: a single item, or (an array) a burst of two or more pending policy requests shown as one group card. */
export type Slot = Pending | Pending[];

/**
 * Walks one manager's items in order; a burst of 2+ policy requests takes the place of its first member. A request that left
 * the pending list (`gone`) stays in its burst, so an answered card keeps its state instead of remounting as a lone card.
 */
export function slotsOf(items: readonly Pending[]): Slot[] {
  const bursts = burstsOf(items.filter((p) => p.kind === "policy")).filter((b) => b.length > 1);
  const inBurst = new Map(bursts.flatMap((b) => b.map((p) => [pendingId(p), b] as const)));
  const out: Slot[] = [];
  for (const it of items) {
    const b = inBurst.get(pendingId(it));
    if (!b) out.push(it);
    else if (b[0] === it) out.push(b);
  }
  return out;
}

/** "project (abc12345)" from a manager's cwd and id; the id alone when the manager is unknown. */
export const managerLabel = (id: string, cwd?: string): string => {
  const base = cwd?.split("/").filter(Boolean).at(-1);
  return base ? `${base} · ${id.slice(0, 8)}` : id.slice(0, 8);
};
