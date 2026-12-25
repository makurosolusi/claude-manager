import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { managerSessions } from "../budget/budget.sessions.ts";
import { configPath, loadConfig, type Config } from "../config/config.store.ts";
import { hostStatePath } from "../host/host.paths.ts";
import { loadState } from "../host/host.state.ts";
import { sync, type SyncResult } from "../ingest/ingest.service.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { finalizeExpiredSleep } from "../policy/policy.service.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { announceSleepEnded } from "../policy/sleep.control.ts";
import { SYNC_INTERVAL_MS } from "../server/dashboard.api.ts";
import type { SyncMeta, SyncStep } from "../server/dashboard.types.ts";
import { bump, TOPICS, type Topic } from "../server/topics.ts";
import { closeArchivedTick } from "../server/workspace.chats.closing.ts";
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
    bumpAll(ACTIVITY_TOPICS);
  }
  state.error = null;
  state.warnings = r.warnings;
}

/** What working Claude sessions can change: everything but config.json's own page. */
const ACTIVITY_TOPICS = TOPICS.filter((t) => t !== "config");
const bumpAll = (topics: readonly Topic[]) => topics.forEach(bump);

/** Files other processes write (CLI, host, another dashboard), and what a change of each may affect. */
const OUTSIDE_FILES: readonly { path: () => string; topics: readonly Topic[] }[] = [
  { path: configPath, topics: TOPICS },
  { path: hostStatePath, topics: ACTIVITY_TOPICS },
];
const fileStamps = new WeakMap<SyncMeta, string[]>();

/** Bumps the topics of an outside file that changed since the last call; the first call only takes note. */
function noteOutsideChanges(state: SyncMeta): void {
  const now = OUTSIDE_FILES.map(({ path }) => {
    const s = statSync(path(), { throwIfNoEntry: false });
    return s ? `${s.mtimeMs}:${s.size}` : "";
  });
  const before = fileStamps.get(state);
  fileStamps.set(state, now);
  if (before) OUTSIDE_FILES.forEach((f, i) => now[i] !== before[i] && bumpAll(f.topics));
}

/** What `finalizeSleepTick` does once a sleep has ended; both are injectable for tests. */
interface SleepEnded {
  /** Runs once the sleep is over (the sync loop moves `changed_at` with it). */
  ended?: () => void;
  /** Tells the host to push the `sleep` event; defaults to the real host call. A string result is a warning. */
  poke?: () => Promise<string | void>;
}

/**
 * Ends a sleep whose `until` has passed (`how: "auto"`) through `applyPolicy`, which reverts the sleep footprint.
 * Then it says so: an `expire` event and a host poke (the live page and Telegram), and `after.ended` (the pages that
 * refetch on `changed_at`). Without that nothing told an open page, which kept showing the sleep until a reload.
 * Skipped read-only (no writes) and on a source run without the dev opt-in (re-apply needs the hook). Never throws:
 * a failure comes back as a sync warning and the banner stays "expired".
 */
export async function finalizeSleepTick(readOnly: boolean, now: Date = new Date(), load: () => Promise<Partial<Config>> = loadConfig, after: SleepEnded = {}): Promise<string | null> {
  if (readOnly || !canApplyHook()) return null;
  let sleep: NonNullable<NonNullable<Config["policy"]>["sleep"]> | undefined;
  try {
    sleep = (await load()).policy?.sleep;
    if (!sleep || Date.parse(sleep.until) > now.getTime()) return null;
    await applyPolicy((c) => finalizeExpiredSleep(c, now));
    console.log(`dashboard: sleep mode ended at ${clockOf(sleep.until)}; prompts restored`);
  } catch (err) {
    return `finish sleep mode: ${(err as Error).message}`;
  }
  after.ended?.();
  try {
    const notice = await announceSleepEnded(sleep.until, now, after.poke);
    return notice ? `sleep mode ended: ${notice}` : null;
  } catch (err) {
    return `sleep mode ended, but it was not announced: ${(err as Error).message}`;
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
    noteOutsideChanges(state);
  } catch (err) {
    // A file that can't be checked may have changed.
    console.warn(`dashboard: check for outside changes failed: ${(err as Error).message}`);
    bumpAll(TOPICS);
  }
  try {
    recordSync(state, await syncFn(db, { config: await config() }), now.getTime());
  } catch (err) {
    // Keep serving the last good data; the next tick retries.
    state.error = (err as Error).message;
    console.error(`dashboard: background sync failed: ${state.error}`);
  }
  try {
    step("sleep");
    const sleep = await finalizeSleepTick(readOnly, now, config, { ended: () => { state.changed_at = new Date().toISOString(); bumpAll(TOPICS); } });
    step("engine");
    const engine = await managersTick(db, readOnly, now, { managerCount: () => managers().length, watcher: (d, at) => watcherTick(d, at) });
    step("budget");
    const budget = await budgetTick(db, readOnly, now, { managerIds: () => managers().map((m) => m.id), sessions: () => managerSessions(managers()), loadConfig: config });
    step("archive");
    steps = [sleep, engine, budget, await closeArchivedTick(db, readOnly, now)];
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
