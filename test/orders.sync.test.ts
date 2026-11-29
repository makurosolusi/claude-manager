import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { ordersCommand, syncLockPath, syncOrders } from "../src/commands/orders.command.ts";
import { ordersDir, readLiftMarker, writeLiftMarker, writeOrder } from "../src/policy/policy.orders.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const S = "11111111-2222-4333-8444-777777777777"; // test-only session id
const NOW = new Date("2026-11-29T10:00:00Z");
const lockAt = (ms: number) => {
  mkdirSync(ordersDir(), { recursive: true });
  writeFileSync(syncLockPath(), String(ms));
};

describe("orders sync lock", () => {
  test("a sync lock under a minute old skips the run; an older one is taken over and released", async () => {
    let applies = 0;
    const apply = async () => void applies++;
    lockAt(NOW.getTime() - 30_000);
    expect(await syncOrders({ lock: true, apply, now: () => NOW })).toBe(false);
    expect(applies).toBe(0);
    expect(existsSync(syncLockPath())).toBe(true); // the live holder's lock stays
    lockAt(NOW.getTime() - 61_000);
    expect(await syncOrders({ lock: true, apply, now: () => NOW })).toBe(true);
    expect(applies).toBe(1);
    expect(existsSync(syncLockPath())).toBe(false);
  });

  test("concurrent syncs pile up to one apply; clear ignores the lock", async () => {
    let applies = 0;
    let release!: () => void;
    const apply = () => (applies++, new Promise<void>((r) => (release = r)));
    const first = syncOrders({ lock: true, apply });
    expect(await syncOrders({ lock: true, apply })).toBe(false);
    expect(await syncOrders({ lock: true, apply })).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(applies).toBe(1);
    lockAt(Date.now());
    expect(await syncOrders({ apply: async () => void applies++ })).toBe(true);
    expect(applies).toBe(2);
  });

  test("a hung apply hits the hard timeout and releases the lock", async () => {
    await expect(syncOrders({ lock: true, apply: () => new Promise(() => undefined), timeoutMs: 20 })).rejects.toThrow("did not finish within 20 ms");
    expect(existsSync(syncLockPath())).toBe(false);
  });

  test("the CLI says when a sync was skipped", async () => {
    lockAt(Date.now());
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.join(" "));
    try {
      expect(await ordersCommand.run(["sync"])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(lines).toEqual(["Another orders sync started under a minute ago; skipped."]);
  });
});

describe("lift marker clamp", () => {
  test("the marker never outlasts the latest active order; with none it is clamped to now", async () => {
    writeOrder(S, ["push"], { source: "host", now: NOW.getTime() - 10 * 60_000 });
    const until = new Date(NOW.getTime() + 50 * 60_000).toISOString();
    writeLiftMarker(new Date(NOW.getTime() + 5 * 3_600_000).toISOString());
    await syncOrders({ apply: async () => undefined, now: () => NOW });
    expect(readLiftMarker()).toBe(until);
    writeLiftMarker(new Date(NOW.getTime() + 5 * 3_600_000).toISOString());
    const later = new Date(Date.parse(until) + 1);
    await syncOrders({ apply: async () => undefined, now: () => later });
    expect(readLiftMarker()).toBe(later.toISOString());
  });

  test("an earlier marker and no marker are left alone", async () => {
    writeOrder(S, ["push"], { source: "host", now: NOW.getTime() });
    const early = new Date(NOW.getTime() + 60_000).toISOString();
    writeLiftMarker(early);
    await syncOrders({ apply: async () => undefined, now: () => NOW });
    expect(readLiftMarker()).toBe(early);
    writeLiftMarker(null);
    await syncOrders({ apply: async () => undefined, now: () => NOW });
    expect(readLiftMarker()).toBeNull();
  });
});
