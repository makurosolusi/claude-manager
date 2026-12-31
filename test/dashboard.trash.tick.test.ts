import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { startTrashPurgeLoop, trashPurgeTick } from "../src/commands/dashboard.trash.tick.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

test("old program copies are swept even when the purge failed, and a failing sweep is logged, never thrown", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    let swept = 0;
    await trashPurgeTick(async () => { throw new Error("x"); }, async () => {}, () => void swept++);
    expect(swept).toBe(1);
    await trashPurgeTick(async () => 0, async () => {}, () => { throw new Error("disk gone"); });
    expect(err).toHaveBeenCalledWith("machine: removing old program copies failed: disk gone");
  } finally {
    err.mockRestore();
  }
});

// Linux keeps no copies, so it sweeps none.
test.skipIf(process.platform === "linux")("by default the copy beside the live program that nothing runs from goes", async () => {
  const kept = `${liveBinPath()}.old-1`;
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, "old");
  await trashPurgeTick(async () => 0, async () => {});
  expect(existsSync(kept)).toBe(false);
});

test("read-only: no loop and no purge", () => {
  let calls = 0;
  expect(startTrashPurgeLoop(true, async () => ++calls)).toBeNull();
  expect(calls).toBe(0);
});

test("purges at start, then on the interval", async () => {
  let calls = 0;
  const timer = startTrashPurgeLoop(false, async () => ++calls);
  clearInterval(timer!);
  await Bun.sleep(0);
  expect(calls).toBe(1);
});

test("a failed purge is logged with context, never thrown", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    await trashPurgeTick(async () => { throw new Error("lock held by pid 7"); });
    expect(err).toHaveBeenCalledWith("machine: trash purge failed: lock held by pid 7");
  } finally {
    err.mockRestore();
  }
});
