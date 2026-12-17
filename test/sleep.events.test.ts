import { describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { HOUR_MS } from "../src/policy/policy.sleep.constants.ts";
import { appendSleepEvent, lastSleepEvent, managerChangesSince, readSleepEvents, SLEEP_EVENTS_KEEP, sleepEventsPath } from "../src/policy/sleep.events.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const NOW = new Date("2026-12-18T22:00:00.000Z"); // test-only fake clock

describe("the sleep events log", () => {
  test("no file is no events; an append stores id, time and the fields, owner-only mode", () => {
    expect(readSleepEvents()).toEqual([]);
    expect(lastSleepEvent()).toBeNull();
    const e = appendSleepEvent({ action: "on", by: "manager:m1", reason: "night work", until: "2026-12-19T06:00:00.000Z", scope: "managers" }, NOW);
    expect(e).toMatchObject({ action: "on", by: "manager:m1", reason: "night work", at: NOW.toISOString(), scope: "managers" });
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(readSleepEvents()).toEqual([e]);
    expect(lastSleepEvent()).toEqual(e);
    if (process.platform !== "win32") expect(statSync(sleepEventsPath()).mode & 0o777).toBe(0o600);
  });

  test("only manager changes in the last hour count toward the rate limit", () => {
    appendSleepEvent({ action: "on", by: "manager:m1", reason: "a" }, new Date(NOW.getTime() - 2 * HOUR_MS));
    appendSleepEvent({ action: "extend", by: "manager:m2", reason: "b" }, new Date(NOW.getTime() - 10 * 60_000));
    appendSleepEvent({ action: "off", by: "cli", reason: "" }, new Date(NOW.getTime() - 5 * 60_000));
    appendSleepEvent({ action: "off", by: "dashboard", reason: "" }, new Date(NOW.getTime() - 4 * 60_000));
    expect(managerChangesSince(NOW.getTime() - HOUR_MS)).toBe(1);
    expect(managerChangesSince(NOW.getTime() - 3 * HOUR_MS)).toBe(2);
  });

  test("a torn or foreign line is skipped, the rest still reads", () => {
    const e = appendSleepEvent({ action: "off", by: "cli", reason: "" }, NOW);
    appendFileSync(sleepEventsPath(), '{"id":"x","by"\nnot json\n{"nope":1}\n');
    expect(readSleepEvents()).toEqual([e]);
  });

  test("the file keeps the last SLEEP_EVENTS_KEEP lines", () => {
    for (let i = 0; i < SLEEP_EVENTS_KEEP + 3; i++) appendSleepEvent({ action: "on", by: "cli", reason: `r${i}` }, NOW);
    const all = readSleepEvents();
    expect(all).toHaveLength(SLEEP_EVENTS_KEEP);
    expect(all.at(-1)!.reason).toBe(`r${SLEEP_EVENTS_KEEP + 2}`);
    expect(readFileSync(sleepEventsPath(), "utf8").trim().split("\n")).toHaveLength(SLEEP_EVENTS_KEEP);
  });
});
