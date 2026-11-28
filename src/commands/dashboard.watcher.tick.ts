import type { Database } from "bun:sqlite";
import { escalateDenyCounts } from "../db/policy.repository.ts";
import { HostDownError } from "../host/host.client.ts";
import { watcherCandidates, WATCH_WINDOW_MS } from "../policy/policy.request.ts";
import { readRequests } from "../policy/policy.requests.store.ts";
import { defaultCall, type HostCaller } from "../server/policy.requests.api.ts";

/** Most requests the watcher files in one tick (a burst of denied cells shouldn't flood the owner's inbox). */
export const WATCHER_MAX_PER_TICK = 2;
export const WATCHER_MANAGER_ID = "watcher";

export interface WatcherResult { filed: number; warning?: string }

/**
 * Sync-loop step (PLAN/10 §8): files an allow request per row.cap blocked repeatedly in the last WATCH_WINDOW_MS, through
 * the host (the only writer of policy-requests.json). Never throws for host trouble: a down host or a refused filing
 * comes back as `warning` and the next tick retries.
 */
export async function watcherTick(db: Database, now: Date = new Date(), call: HostCaller = defaultCall): Promise<WatcherResult> {
  const counts = escalateDenyCounts(db, new Date(now.getTime() - WATCH_WINDOW_MS).toISOString());
  const candidates = watcherCandidates(counts, readRequests(), now).slice(0, WATCHER_MAX_PER_TICK);
  let filed = 0;
  const warnings: string[] = [];
  for (const { change, reason } of candidates) {
    try {
      await call({ verb: "policy.request", args: { managerId: WATCHER_MANAGER_ID, changes: [change], reason } });
      filed++;
    } catch (err) {
      if (err instanceof HostDownError) return { filed, warning: `policy watcher: ${err.message}` };
      warnings.push(`${change.row}.${change.capability}: ${(err as Error).message}`);
    }
  }
  return { filed, ...(warnings.length ? { warning: `policy watcher could not file: ${warnings.join("; ")}` } : {}) };
}
