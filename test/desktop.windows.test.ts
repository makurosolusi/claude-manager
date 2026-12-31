import { expect, spyOn, test } from "bun:test";
import { createWindowList, listWindows } from "../src/desktop/desktop.windows.ts";
import { createEndApp, isRunning, realBrokerDeps } from "../src/server/desktop.deps.ts";

// Only reads this Mac. No test here may end a program: `endApp` gets a fake `kill`, or is refused.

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

test("endApp signals only the named program, and never one that may be in use without a window", () => {
  const ended: number[] = [];
  let found: string | null = "com.apple.TextEdit";
  const end = createEndApp(() => found, (pid) => void ended.push(pid));
  expect(end(500, "com.apple.TextEdit")).toBe(true);
  expect(end(500, "com.apple.Preview")).toBe(false);
  for (const id of ["com.apple.finder", "com.apple.Music", "com.apple.podcasts", "com.apple.QuickTimePlayerX", "com.spotify.client", "org.videolan.vlc", "com.apple.Terminal", "com.apple.Passwords"]) {
    found = id;
    expect(end(500, id)).toBe(false);
  }
  found = "com.apple.TextEdit";
  for (const pid of [0, -1, 1, 1.5, NaN, process.pid]) expect(end(pid, "com.apple.TextEdit")).toBe(false);
  found = null;
  expect(end(500, "com.apple.TextEdit")).toBe(false);
  expect(ended).toEqual([500]);
});

mac("the real endApp refuses a pid whose program is another one", () => {
  const { endApp } = realBrokerDeps();
  const child = Bun.spawn(["/bin/sleep", "5"]);
  try {
    expect(endApp(child.pid, "com.apple.TextEdit")).toBe(false);
    expect(child.killed).toBe(false);
  } finally {
    child.kill();
  }
});
