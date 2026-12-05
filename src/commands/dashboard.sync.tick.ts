import type { Database } from "bun:sqlite";
import { loadConfig, type Config } from "../config/config.store.ts";
import { loadState } from "../host/host.state.ts";
import { sync, type SyncResult } from "../ingest/ingest.service.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { finalizeExpiredSleep } from "../policy/policy.service.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { SYNC_INTERVAL_MS } from "../server/dashboard.api.ts";
import type { SyncMeta, SyncStep } from "../server/dashboard.types.ts";
import { budgetTick } from "./dashboard.budget.tick.ts";
import { managersTick } from "./dashboard.managers.tick.ts";
import { watcherTick } from "./dashboard.watcher.tick.ts";

/**
 * Every `changed_at` move makes each open page refetch (Overview alone runs 7 scans), so while ingest keeps changing it
 * moves at most once per this long. The first change after a quiet spell still shows at once; a held one on a later tick.
 */
export const CHANGE_DEBOUNCE_MS = 15_000;
/** Metas with a change not yet published in `changed_at`. */
const pendingChange = new WeakSet<SyncMeta>();

/** Records a sync outcome in `state` for /api/meta. */
export function recordSync(state: SyncMeta, r: SyncResult, now = Date.now()) {
  state.synced_at = new Date(now).toISOString();
  // New policy audit rows count as a change too, so the audit table and the policy-backed surfaces refetch.
  if (r.newRequests > 0 || r.changed > 0 || (r.policyAudit?.added ?? 0) > 0) pendingChange.add(state);
  if (pendingChange.has(state) && (!state.changed_at || now - Date.parse(state.changed_at) >= CHANGE_DEBOUNCE_MS)) {
    state.changed_at = state.synced_at;
    pendingChange.delete(state);
  }
  state.error = null;
  state.warnings = r.warnings;
}

/**
 * Ends a sleep whose `until` has passed (`how: "auto"`) through `applyPolicy`, which reverts the sleep footprint.
 * Skipped read-only (no writes) and on a source run without the dev opt-in (re-apply needs the hook). Never throws:
 * a failure comes back as a sync warning and the banner stays "expired".
 */
export async function finalizeSleepTick(readOnly: boolean, now: Date = new Date(), load: () => Promise<Partial<Config>> = loadConfig): Promise<string | null> {
  if (readOnly || !canApplyHook()) return null;
  try {
    const sleep = (await load()).policy?.sleep;
    if (!sleep || Date.parse(sleep.until) > now.getTime()) return null;
    await applyPolicy((c) => finalizeExpiredSleep(c, now));
    console.log(`dashboard: sleep mode ended at ${clockOf(sleep.until)}; prompts restored`);
    return null;
  } catch (err) {
    return `finish sleep mode: ${(err as Error).message}`;
  }
}

/** Runs `fn` on the first call only and hands every later call the same value; a throw is not kept (the next call retries). */
const once = <T>(fn: () => T): (() => T) => {
  let hit: { v: T } | undefined;
  return () => (hit ??= { v: fn() }).v;
};

/**
 * One background tick: sync, then finish an expired sleep, keep the managers host up when it is in use, and push the
 * budget state to it. The later steps run even when the sync throws. `syncFn` is injectable for tests.
 * config.json and host/state.json are read once per tick and shared; each step still reports its own read failure. The
 * sleep finalizer rewrites only `policy.sleep`, which the budget doesn't read.
 * `state.busy` names the step running now, so the page can say what holds up the next ingest instead of "stalled".
 */
export async function syncTick(db: Database, state: SyncMeta, readOnly: boolean, syncFn: typeof sync = sync, now = new Date()): Promise<void> {
  const config = once(loadConfig);
  const managers = once(() => loadState().managers);
  let steps: (string | null)[] = [];
  const step = (s: SyncStep) => { state.busy = { step: s, since: new Date().toISOString() }; };
  step("ingest");
  try {
    recordSync(state, await syncFn(db, { config: await config() }), now.getTime());
  } catch (err) {
    // Keep serving the last good data; the next tick retries.
    state.error = (err as Error).message;
    console.error(`dashboard: background sync failed: ${state.error}`);
  }
  try {
    step("sleep");
    const sleep = await finalizeSleepTick(readOnly, now, config);
    step("engine");
    const engine = await managersTick(db, readOnly, now, { managerCount: () => managers().length, watcher: (d, at) => watcherTick(d, at) });
    step("budget");
    const budget = await budgetTick(db, readOnly, now, { managerIds: () => managers().map((m) => m.id), loadConfig: config });
    steps = [sleep, engine, budget];
  } finally {
    delete state.busy;
  }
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
