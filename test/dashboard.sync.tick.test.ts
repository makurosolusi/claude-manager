import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { BUDGET_REPUSH_MS, budgetTick } from "../src/commands/dashboard.budget.tick.ts";
import { CHANGE_DEBOUNCE_MS, recordSync, syncTick } from "../src/commands/dashboard.sync.tick.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import * as hostState from "../src/host/host.state.ts";
import type { HostCall } from "../src/host/host.types.ts";
import type { SyncResult } from "../src/ingest/ingest.service.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
beforeEach(() => {
  db = openDb();
});
afterEach(() => db.close());

// test-only sync outcomes
const quiet: SyncResult = { files: 1, changed: 0, newRequests: 0, badLines: 0, recomputed: 0, unpriced: [], policyAudit: null, warnings: [], ms: 1 };
const busy: SyncResult = { ...quiet, changed: 1, newRequests: 3 };
const meta = (): SyncMeta => ({ synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 5000 });

test("a tick reads config.json and host/state.json once, and hands the config to sync", async () => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ storePromptText: false }));
  const file = spyOn(Bun, "file");
  const state = spyOn(hostState, "loadState");
  let given: unknown;
  try {
    await syncTick(db, meta(), false, async (_db, opts) => ((given = opts?.config), quiet));
    expect(file.mock.calls.filter(([p]) => String(p) === configPath())).toHaveLength(1);
    expect(state).toHaveBeenCalledTimes(1);
  } finally {
    file.mockRestore();
    state.mockRestore();
  }
  expect(given).toMatchObject({ storePromptText: false });
});

test("changed_at moves at once after a quiet spell, then at most once per debounce window", () => {
  const m = meta();
  const t0 = Date.parse("2026-11-29T10:00:00Z");
  recordSync(m, busy, t0);
  expect(m.changed_at).toBe(new Date(t0).toISOString());
  recordSync(m, busy, t0 + 5_000);
  recordSync(m, quiet, t0 + 10_000);
  expect(m.changed_at).toBe(new Date(t0).toISOString()); // held
  recordSync(m, quiet, t0 + CHANGE_DEBOUNCE_MS);
  expect(m.changed_at).toBe(new Date(t0 + CHANGE_DEBOUNCE_MS).toISOString()); // the held change lands on a quiet tick
  recordSync(m, quiet, t0 + 3 * CHANGE_DEBOUNCE_MS);
  expect(m.changed_at).toBe(new Date(t0 + CHANGE_DEBOUNCE_MS).toISOString()); // nothing pending: no move
});

test("the budget state is pushed only when it changes, or again after BUDGET_REPUSH_MS", async () => {
  const calls: HostCall[] = [];
  const call = async (r: HostCall) => (calls.push(r), { accepted: true });
  let dailyUsd = 20;
  const deps = { call, managerIds: () => ["m1"], loadConfig: async () => ({ smart: { budget: { enabled: true, dailyUsd, perManager: {} } } as never }) };
  const t0 = new Date("2026-11-29T10:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);
  await budgetTick(db, false, t0, deps);
  await budgetTick(db, false, at(5_000), deps);
  expect(calls).toHaveLength(1);
  dailyUsd = 30;
  await budgetTick(db, false, at(10_000), deps);
  expect(calls).toHaveLength(2);
  await budgetTick(db, false, at(10_000 + BUDGET_REPUSH_MS), deps);
  expect(calls).toHaveLength(3);
});

test("a failed budget push is retried on the next tick", async () => {
  let fail = true;
  const calls: HostCall[] = [];
  const call = async (r: HostCall) => {
    calls.push(r);
    if (fail) throw new Error("socket reset");
    return { accepted: true };
  };
  const deps = { call, managerIds: () => ["m1"], loadConfig: async () => ({}) };
  expect(await budgetTick(db, false, new Date(), deps)).toBe("budget: socket reset");
  fail = false;
  expect(await budgetTick(db, false, new Date(), deps)).toBeNull();
  expect(calls).toHaveLength(2);
});

test("a tick names the step it is on in `busy` (ingest first) and clears it when done", async () => {
  const m = meta();
  let during: SyncMeta["busy"];
  await syncTick(db, m, true, async () => ((during = m.busy), quiet));
  expect(during?.step).toBe("ingest");
  expect(m.busy).toBeUndefined();
  expect(m.synced_at).not.toBeNull();
});
