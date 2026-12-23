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

unix.test("what the guard reports about a leftover has no environment, and argv secrets are redacted and cut", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-leak-")); // test-only
  const envValue = "fake-env-value-not-a-secret"; // test-only: stands in for a token of the parent's environment
  const argValue = "fake-argv-value-not-a-secret"; // test-only
  try {
    const sleep = "setTimeout(() => {}, 30000)";
    // Before HOME in the environment, so cutting at HOME would not hide it.
    const run = (...args: string[]) => Bun.spawn([process.execPath, "-e", sleep, ...args], { env: { CLAUDE_CODE_MESSAGING_TOKEN: envValue, HOME: dir }, detached: true, stdout: "ignore", stderr: "ignore" });
    const short = run("--token", argValue);
    const long = run("word ".repeat(100));
    for (const end = Date.now() + 3000; (await procsUnder(dir)).length < 2 && Date.now() < end; ) await Bun.sleep(25);
    const left = await reapUnder(dir, 1000);
    const of = (pid: number) => left.find((p) => p.pid === pid)!.command;
    expect(of(short.pid)).not.toContain(envValue);
    expect(of(short.pid)).not.toContain("CLAUDE_CODE_MESSAGING_TOKEN");
    expect(of(short.pid)).toContain("--token ***");
    expect(of(short.pid)).not.toContain(argValue);
    expect(of(long.pid).length).toBeLessThanOrEqual(200);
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
