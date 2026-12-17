import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { appDir } from "../src/app.paths.ts";
import { isProtectionFile } from "../src/policy/policy.three.ts";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { HOUR_MS, SLEEP_AGENT_CHANGES_PER_HOUR } from "../src/policy/policy.sleep.constants.ts";
import { appendSleepEvent, sleepEventsPath } from "../src/policy/sleep.events.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { changeSleep } from "../src/policy/sleep.control.ts";
import { readSleepEvents } from "../src/policy/sleep.events.ts";
import { useTempHome } from "./test.home.ts";

// changeSleep in a temp HOME: never the machine's own ~/.claude-manager. No host runs there, so the poke finds none.

const ctx = useTempHome();
const AGENT: Caller = { agent: true, id: "m1", by: "manager:m1" };
const OWNER: Caller = { agent: false, id: null, by: "cli" };

function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}
async function enforced() {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
}
const on = (caller: Caller | undefined, extra: Partial<Parameters<typeof changeSleep>[0]> = {}) =>
  changeSleep({ action: "on", input: { projectDir: repo(), scope: "managers", for: "2h" }, reason: "night work", caller, devHook: true, ...extra });

describe("changeSleep", () => {
  test("a manager starts, extends and wakes: stamped, logged, and told nothing when no host runs", async () => {
    await enforced();
    const started = await on(AGENT);
    expect(started.notice).toBeUndefined();
    expect((await loadConfig()).policy!.sleep).toMatchObject({ by: "manager:m1", reason: "night work", scope: "managers" });
    const extended = await on(AGENT, { input: { projectDir: repo(), scope: "managers", for: "5h" }, reason: "more to do" });
    expect(extended.event.action).toBe("extend");
    expect((await loadConfig()).policy!.sleep).toMatchObject({ by: "manager:m1", reason: "night work" }); // the starter stays
    const off = await changeSleep({ action: "off", reason: "done", caller: AGENT, devHook: true });
    expect(off.event).toMatchObject({ action: "off", by: "manager:m1", reason: "done" });
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    expect(readSleepEvents().map((e) => [e.action, e.by])).toEqual([["on", "manager:m1"], ["extend", "manager:m1"], ["off", "manager:m1"]]);
  });

  test("a manager must give a reason, and nothing is written or logged without one", async () => {
    await enforced();
    await expect(on(AGENT, { reason: "  " })).rejects.toThrow(/must give a reason/);
    await expect(changeSleep({ action: "off", caller: AGENT })).rejects.toThrow(/must give a reason/);
    await expect(on(AGENT, { reason: "x".repeat(201) })).rejects.toThrow(/limit is 200/);
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    expect(readSleepEvents()).toEqual([]);
  });

  test(`at most ${SLEEP_AGENT_CHANGES_PER_HOUR} manager changes an hour; the owner is not limited and does not count`, async () => {
    await enforced();
    await on(AGENT);
    await changeSleep({ action: "off", reason: "a", caller: AGENT, devHook: true });
    await on(AGENT);
    await expect(changeSleep({ action: "off", reason: "b", caller: AGENT, devHook: true })).rejects.toThrow(/used up/);
    expect((await loadConfig()).policy!.sleep).toBeDefined();
    await changeSleep({ action: "off", caller: OWNER, devHook: true }); // the owner wakes it, no reason needed
    expect(readSleepEvents().at(-1)).toMatchObject({ action: "off", by: "cli", reason: "" });
    await on(OWNER, { input: { projectDir: repo(), scope: "all", until: "off" } });
    expect((await loadConfig()).policy!.sleep).toMatchObject({ scope: "all", by: "cli" });
  });

  test("the rate limit is a rolling hour: old manager changes do not count", async () => {
    await enforced();
    for (let i = 0; i < SLEEP_AGENT_CHANGES_PER_HOUR; i++) appendSleepEvent({ action: "on", by: "manager:m1", reason: "old" }, new Date(Date.now() - 2 * HOUR_MS));
    expect((await on(AGENT)).event.action).toBe("on");
    for (let i = 0; i < SLEEP_AGENT_CHANGES_PER_HOUR; i++) appendSleepEvent({ action: "extend", by: "manager:m1", reason: "burst" });
    await expect(on(AGENT, { input: { projectDir: repo(), scope: "managers", for: "3h" } })).rejects.toThrow(/used up/);
  });

  test("a change that cannot be logged is not left standing: a new sleep is turned back off and the call fails", async () => {
    await enforced();
    mkdirSync(dirname(sleepEventsPath()), { recursive: true });
    writeFileSync(sleepEventsPath(), "");
    chmodSync(sleepEventsPath(), 0o400); // a read-only log: it reads (empty) but cannot be appended
    await expect(on(AGENT)).rejects.toThrow(/not logged.*turned back off/);
    expect(isProtectionFile(join(appDir(), "sleep", "change.lock"), undefined, ctx.home)).toBe(true);
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
  });

  test("managers acting together cannot pass the hourly limit", async () => {
    await enforced();
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map((i) => on(AGENT, { reason: `r${i}` })));
    expect(results.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(SLEEP_AGENT_CHANGES_PER_HOUR);
    expect(readSleepEvents().length).toBeLessThanOrEqual(SLEEP_AGENT_CHANGES_PER_HOUR);
  });

  test("the dashboard (no caller) is logged as dashboard and may do what the owner does", async () => {
    await enforced();
    const r = await on(undefined, { reason: undefined, input: { projectDir: repo(), scope: "all", until: "off" } });
    expect(r.event).toMatchObject({ by: "dashboard", reason: "" });
  });
});
