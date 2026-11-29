import { beforeEach, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { compileSnapshot } from "../src/policy/policy.compile.ts";
import { applyPreset, clearSleep, setEscalate, setSleep } from "../src/policy/policy.service.ts";
import { SLEEP_MAIN_ROW } from "../src/policy/policy.sleep.ts";
import { applySleepFixes, assertSleepRestore, sleepFixes, undoSleepFixes } from "../src/policy/policy.sleep.fix.ts";
import type { PolicyConfig } from "../src/policy/policy.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const now = new Date("2026-11-28T22:00:00.000Z");
const dir = "/work/repo"; // test-only path
let base: Config;
beforeEach(async () => {
  base = await loadConfig();
});

test("Autonomous holds a sleep without any fix; the compiled main row is Balanced's sleep row", () => {
  const auto = applyPreset(base, "autonomous", "user");
  expect(sleepFixes(auto.policy!)).toEqual([]);
  const asleep = setSleep(auto, { projectDir: dir }, now);
  expect(asleep.policy).toMatchObject({ preset: "autonomous", sleep: { projectDir: dir } });
  expect(asleep.policy!.sleep!.restore).toBeUndefined();
  expect(SLEEP_MAIN_ROW.autonomous).toEqual(SLEEP_MAIN_ROW.balanced);
  expect(compileSnapshot(asleep, { installs: {} } as never).sleep!.mainRow).toMatchObject({ git: "allow", web: "ask", push: "ask" });
});

test("fix turns escalation on and wake restores it exactly: false stays false, unset stays unset", () => {
  const off = setEscalate(applyPreset(base, "balanced", "user"), false);
  const asleep = setSleep(off, { projectDir: dir, fix: true }, now);
  expect(asleep.policy).toMatchObject({ escalate: true, sleep: { restore: { escalate: false } } });
  expect(clearSleep(asleep, "off", now).policy!.escalate).toBe(false);

  const { escalate: _e, ...unset } = applyPreset(base, "balanced", "user").policy!;
  const fixed = applySleepFixes(unset as PolicyConfig);
  expect(fixed.restore).toEqual({ escalate: null });
  expect("escalate" in undoSleepFixes(fixed.policy, fixed.restore!)).toBe(false);
});

test("scope fix keeps overrides and comes back with the same projectDir", () => {
  const project = applyPreset(base, "strict", "project", { projectDir: dir }).policy!;
  const withRow = { ...project, overrides: { coder: { shell: "allow" as const } } };
  const { policy, restore } = applySleepFixes(withRow);
  expect(policy).toMatchObject({ scope: "user", preset: "strict", overrides: withRow.overrides });
  expect(policy.projectDir).toBeUndefined();
  expect(undoSleepFixes(policy, restore!)).toEqual(withRow);
});

test("a ready policy needs no fix, and fix leaves it unchanged", () => {
  const ready = applyPreset(base, "balanced", "user").policy!;
  expect(applySleepFixes(ready)).toEqual({ policy: ready });
});

test("assertSleepRestore rejects a bad stored shape (400)", () => {
  for (const bad of [null, [], { other: 1 }, { enabled: true }, { escalate: true }, { scope: {} }, { scope: { projectDir: "" } }]) {
    expect(() => assertSleepRestore(bad)).toThrow(CliError);
  }
  expect(() => assertSleepRestore({ enabled: false, escalate: null, scope: { projectDir: dir } })).not.toThrow();
});
