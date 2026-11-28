import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { sync, type SyncResult } from "../ingest/ingest.service.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { finalizeExpiredSleep } from "../policy/policy.service.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { SYNC_INTERVAL_MS } from "../server/dashboard.api.ts";
import type { SyncMeta } from "../server/dashboard.types.ts";
import { budgetTick } from "./dashboard.budget.tick.ts";
import { managersTick } from "./dashboard.managers.tick.ts";
import { finalizeTemporaryTick } from "./dashboard.policy.tick.ts";

/** Records a sync outcome in `state` for /api/meta. */
export function recordSync(state: SyncMeta, r: SyncResult) {
  state.synced_at = new Date().toISOString();
  // New policy audit rows count as a change too, so the audit table and the policy-backed surfaces refetch.
  if (r.newRequests > 0 || r.changed > 0 || (r.policyAudit?.added ?? 0) > 0) state.changed_at = state.synced_at;
  state.error = null;
  state.warnings = r.warnings;
}

/**
 * Ends a sleep whose `until` has passed (`how: "auto"`) through `applyPolicy`, which reverts the sleep footprint.
 * Skipped read-only (no writes) and on a source run without the dev opt-in (re-apply needs the hook). Never throws:
 * a failure comes back as a sync warning and the banner stays "expired".
 */
export async function finalizeSleepTick(readOnly: boolean, now: Date = new Date()): Promise<string | null> {
  if (readOnly || !canApplyHook()) return null;
  try {
    const sleep = (await loadConfig()).policy?.sleep;
    if (!sleep || Date.parse(sleep.until) > now.getTime()) return null;
    await applyPolicy((c) => finalizeExpiredSleep(c, now));
    console.log(`dashboard: sleep mode ended at ${clockOf(sleep.until)}; prompts restored`);
    return null;
  } catch (err) {
    return `finish sleep mode: ${(err as Error).message}`;
  }
}

/**
 * One background tick: sync, then finish an expired sleep, revert expired temporary cells, keep the managers host up
 * when it is in use, and push the budget state to it. The later steps run even when the sync throws. `syncFn` is injectable for tests.
 */
export async function syncTick(db: Database, state: SyncMeta, readOnly: boolean, syncFn: typeof sync = sync): Promise<void> {
  try {
    recordSync(state, await syncFn(db));
  } catch (err) {
    // Keep serving the last good data; the next tick retries.
    state.error = (err as Error).message;
    console.error(`dashboard: background sync failed: ${state.error}`);
  }
  const steps = [await finalizeSleepTick(readOnly), await finalizeTemporaryTick(readOnly), await managersTick(db, readOnly), await budgetTick(db, readOnly)];
  for (const warning of steps) {
    if (warning) state.warnings = [...state.warnings, warning];
  }
}

export function startSyncLoop(db: Database, state: SyncMeta, readOnly: boolean) {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await syncTick(db, state, readOnly, sync);
    } finally {
      running = false;
    }
  }, SYNC_INTERVAL_MS);
}
