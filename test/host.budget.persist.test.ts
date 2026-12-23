import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { budgetStatePath, HostBudget } from "../src/host/host.budget.ts";
import type { BudgetState, ManagerRecord } from "../src/host/host.types.ts";
import type { ModState } from "../src/mod/mod.state.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

// H2: the last pushed budget state survives a host restart, so a restart never lifts a pause.

const home = useTempHome();
const NOW = new Date("2026-11-29T10:01:00.000Z"); // test-only
const PAUSED: BudgetState = { level: "paused", spentTodayUsd: 20, limitTodayUsd: 20, at: "2026-11-29T10:00:00.000Z", perManager: { a: { level: "paused", spentTodayUsd: 5 } } }; // test-only

function host(statePath: string, now = () => NOW) {
  const mods: ModState[] = [];
  const logs: string[] = [];
  const reg = {
    list: () => [{ id: "a", pid: null, status: "suspended" } as unknown as ManagerRecord],
    stop: async () => ({}) as ManagerRecord, interrupt: async () => undefined, quietChild: () => false, stopWhenQuiet: async () => false, recordExit: () => ({}) as ManagerRecord,
  };
  const budget = new HostBudget({
    reg, log: (l) => void logs.push(l), onEvent: () => undefined, writeModState: (s) => void mods.push(s), statePath, now,
    modBase: () => ({ routing: "auto", planGuard: true, tiers: { basic: "b", work: "w", think: "t" } }),
  });
  return { budget, mods, logs };
}

test("a pause survives a restart: the new instance gates and its first mod write drops prompts", () => {
  const path = join(home.app, "host", "budget.json");
  host(path).budget.apply(PAUSED);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(PAUSED);
  expectMode(path, 0o600);

  const after = host(path); // the restarted host
  expect(after.budget.current()).toEqual(PAUSED);
  expect(after.budget.paused("a")).toBe(true);
  expect(() => after.budget.gate("a", "send")).toThrow("budget paused for today");
  after.budget.writeMod();
  expect(after.mods[0]!.perManager.a).toMatchObject({ dropPrompts: true });
});

test("a saved pause from yesterday lifts at local midnight; a broken file is no state, logged", () => {
  const path = join(home.app, "budget.json");
  host(path).budget.apply(PAUSED);
  const tomorrow = host(path, () => new Date("2026-11-30T12:00:00.000Z"));
  expect(tomorrow.budget.paused("a")).toBe(false);

  writeFileSync(path, "{nope");
  const broken = host(path);
  expect(broken.budget.current()).toBeNull();
  expect(broken.logs[0]).toContain("budget: ignoring the saved state");
  expect(host(join(home.app, "missing.json")).logs).toEqual([]);
});

test("budgetStatePath lives in the host dir", () => {
  expect(budgetStatePath()).toBe(join(home.app, "host", "budget.json"));
});
