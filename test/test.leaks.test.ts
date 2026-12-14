import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "./test.platform.ts";
import { procsUnder, reapUnder, spawnCount } from "./test.leaks.ts";

const unix = posixOnly("process listing with ps or /proc");

unix.test("the leak guard finds a process by HOME in its environment or the dir in its argv and stops both", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-leak-")); // test-only
  try {
    const sleep = "setTimeout(() => {}, 30000)";
    const byEnv = Bun.spawn([process.execPath, "-e", sleep], { env: { ...process.env, HOME: dir }, detached: true, stdout: "ignore", stderr: "ignore" });
    const byArgv = Bun.spawn([process.execPath, "-e", sleep, dir], { detached: true, stdout: "ignore", stderr: "ignore" });
    for (const end = Date.now() + 3000; (await procsUnder(dir)).length < 2 && Date.now() < end; ) await Bun.sleep(25);
    const left = await reapUnder(dir, 1000);
    expect(left.map((p) => p.pid).sort()).toEqual([byEnv.pid, byArgv.pid].sort());
    await Promise.all([byEnv.exited, byArgv.exited]);
    expect(await procsUnder(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Bun's spawnSync can miss a child's exit and spin forever; the guard runs at every temp-HOME cleanup, so it must never
// use it, and its own `ps` must not count as a spawn (or every cleanup would look like one that needs a scan).
unix.test("the leak guard never calls Bun.spawnSync and its own ps is not counted as a spawn", async () => {
  const sync = spyOn(Bun, "spawnSync");
  try {
    const before = spawnCount();
    expect(await reapUnder(join(tmpdir(), `cm-leak-none-${process.pid}-${Date.now()}`))).toEqual([]); // test-only: never created
    expect(sync).not.toHaveBeenCalled();
    expect(spawnCount()).toBe(before);
  } finally {
    sync.mockRestore();
  }
});

test("spawnCount counts every Bun.spawn and Bun.spawnSync of this process", async () => {
  const before = spawnCount();
  await Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore" }).exited;
  Bun.spawnSync([process.execPath, "-e", ""]);
  expect(spawnCount()).toBe(before + 2);
});
