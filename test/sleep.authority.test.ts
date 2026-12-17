import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { assertOwnerLoosens } from "../src/policy/policy.owner.ts";
import { HOUR_MS, SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";
import type { SleepConfig } from "../src/policy/policy.types.ts";
import { assertAgentSleep } from "../src/policy/sleep.authority.ts";
import { baseConfig, policyConfig } from "./policy.eval.fixture.ts";

// What a main manager may do to sleep mode, as the pure rule and through `assertOwnerLoosens` (the gate every write route passes).

const NOW = new Date("2026-12-18T22:00:00.000Z"); // test-only fake clock
const AGENT: Caller = { agent: true, id: "m1", by: "manager:m1" };
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR_MS).toISOString();
const sleepOf = (o: Partial<SleepConfig> = {}): SleepConfig => ({ since: NOW.toISOString(), until: at(8), projectDir: "/p", maxContinues: 50, scope: "managers", by: "manager:m1", reason: "night work", ...o });
const cfg = (sleep?: SleepConfig): Config => ({ ...baseConfig(), policy: { ...policyConfig("ask"), ...(sleep ? { sleep } : {}) } });
const awake = cfg();
const refused = (before: Config, next: Config, re: RegExp) => expect(() => assertAgentSleep(before, next, AGENT, NOW)).toThrow(re);

describe("turning sleep on", () => {
  test("a manager may start managers-scope sleep with a reason, up to 24 h", () => {
    expect(() => assertAgentSleep(awake, cfg(sleepOf()), AGENT, NOW)).not.toThrow();
    expect(() => assertAgentSleep(awake, cfg(sleepOf({ until: at(24) })), AGENT, NOW)).not.toThrow();
  });
  test("not over every session (--all), not without an end, not past 24 h, not without a reason, not in another's name", () => {
    refused(awake, cfg(sleepOf({ scope: "all" })), /every Claude Code session/);
    refused(awake, cfg(sleepOf({ until: SLEEP_NO_END })), /without an end/);
    refused(awake, cfg(sleepOf({ until: at(30) })), /longer than 24 h/);
    refused(awake, cfg(sleepOf({ reason: " " })), /reason/);
    refused(awake, cfg(sleepOf({ by: "cli" })), /your own name/);
  });
});

describe("extending and turning off", () => {
  test("a manager may extend a sleep a manager started, within 24 h of now, changing only the end", () => {
    expect(() => assertAgentSleep(cfg(sleepOf()), cfg(sleepOf({ until: at(20) })), AGENT, NOW)).not.toThrow();
    refused(cfg(sleepOf()), cfg(sleepOf({ until: at(40) })), /longer than 24 h/);
    refused(cfg(sleepOf()), cfg(sleepOf({ until: SLEEP_NO_END })), /without an end/);
    refused(cfg(sleepOf()), cfg(sleepOf({ until: at(20), maxContinues: 10 })), /only change the end/);
    refused(cfg(sleepOf()), cfg(sleepOf({ until: at(20), scope: "all" })), /only change the end/);
  });
  test("a sleep the owner started (or an older one without a starter) cannot be changed by a manager", () => {
    for (const by of ["cli", "dashboard", undefined]) {
      const owner = sleepOf({ by, reason: undefined });
      refused(cfg(owner), cfg({ ...owner, until: at(12) }), /owner started/);
    }
  });
  test("a manager may turn off any sleep, the owner's included", () => {
    for (const s of [sleepOf(), sleepOf({ by: "cli", scope: "all", until: SLEEP_NO_END })]) expect(() => assertAgentSleep(cfg(s), awake, AGENT, NOW)).not.toThrow();
  });
});

describe("the gate every write route passes", () => {
  test("assertOwnerLoosens applies the manager rules to an agent and none to the owner or the dashboard", async () => {
    await expect(assertOwnerLoosens(awake, cfg(sleepOf({ scope: "all" })), AGENT, NOW)).rejects.toThrow(/every Claude Code session/);
    await assertOwnerLoosens(awake, cfg(sleepOf()), AGENT, NOW);
    const owner: Caller = { agent: false, id: null, by: "cli" };
    await assertOwnerLoosens(awake, cfg(sleepOf({ scope: "all", until: SLEEP_NO_END, by: "cli" })), owner, NOW);
    await assertOwnerLoosens(awake, cfg(sleepOf({ scope: "all", until: SLEEP_NO_END })), undefined, NOW);
  });
});
