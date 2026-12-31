import { expect, spyOn, test } from "bun:test";
import { createWindowList, listWindows } from "../src/desktop/desktop.windows.ts";
import { isRunning } from "../src/server/desktop.deps.ts";

// Only reads this Mac.

const mac = test.skipIf(process.platform !== "darwin");

mac("the real list has a number and an owner for each window", () => {
  const all = listWindows(false)!;
  const shown = listWindows(true)!;
  expect(all.length).toBeGreaterThan(0);
  for (const w of [...all, ...shown]) {
    expect(Number.isInteger(w.id) && w.id > 0).toBe(true);
    expect(Number.isInteger(w.pid) && w.pid > 0).toBe(true);
  }
  expect(new Set(all.map((w) => w.id)).size).toBe(all.length);
});

mac("1,000 reads do not grow the memory", () => {
  const read = (times: number) => {
    for (let i = 0; i < times; i++) listWindows(false);
    Bun.gc(true);
    return process.memoryUsage.rss();
  };
  const before = read(200);
  // A list that is not released is over 10 KB a call.
  expect(read(1_000) - before).toBeLessThan(8 * 1024 * 1024);
}, 30_000);

test("null on another system, and when a framework cannot be loaded; said once", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(createWindowList({ platform: "linux" })(true)).toBeNull();
    for (const wrong of [{ graphics: "/nowhere/CoreGraphics" }, { foundation: "/nowhere/CoreFoundation" }]) {
      said.mockClear();
      const list = createWindowList({ ...wrong, platform: "darwin" });
      expect([list(true), list(true)]).toEqual([null, null]);
      expect(said).toHaveBeenCalledTimes(1);
    }
  } finally {
    said.mockRestore();
  }
});

mac("a running program is found by its bundle id; an odd id never", async () => {
  expect(await isRunning("com.apple.finder")).toBe(true);
  expect(await isRunning("com.example.not-there")).toBe(false);
  for (const odd of ["", "com.apple.finder; true", "com.apple.finder\n", "a b", "$(id)"]) expect(await isRunning(odd)).toBe(false);
});
