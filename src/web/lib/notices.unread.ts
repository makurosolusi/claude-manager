import { useSyncExternalStore } from "react";
import type { AuditResponse } from "../../server/policy.types.ts";
import { useApi } from "./api.client.ts";

// How many notices this browser has not shown yet. Looking at the first page of "What happened" reads them.

const KEY = "cm.notices.seen";
const DAY_MS = 86_400_000;
const listeners = new Set<() => void>();
let memory: string | null = null; // used while the browser's storage is blocked

/** Time of the newest notice this browser showed; before the first look, a day ago. */
export function seenAt(now = Date.now()): string {
  try {
    memory = localStorage.getItem(KEY) ?? memory;
  } catch {
    // storage blocked: the memory copy is all there is
  }
  return memory ?? new Date(now - DAY_MS).toISOString();
}

export function markSeen(ts: string): void {
  if (memory !== null && ts <= seenAt()) return;
  memory = ts;
  try {
    localStorage.setItem(KEY, ts);
  } catch {
    // storage blocked: read again after a reload
  }
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const firstLook = seenAt();

/** Unread notices; 0 while loading or on an error. */
export function useUnreadNotices(tick: number): number {
  const seen = useSyncExternalStore(subscribe, () => memory ?? firstLook, () => firstLook);
  const since = new Date(Date.parse(seen) + 1).toISOString();
  return useApi<AuditResponse>("/api/policy/audit", { since, size: 1 }, tick).data?.total ?? 0;
}
