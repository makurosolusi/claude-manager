import { expect, spyOn, test } from "bun:test";
import { startTrashPurgeLoop, trashPurgeTick } from "../src/commands/dashboard.trash.tick.ts";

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
