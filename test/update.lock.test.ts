import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { changesProtection } from "../src/policy/policy.three.ts";
import { updateHelperMain } from "../src/update/update.helper.ts";
import { updateLockHeld, updateLockPath, withUpdateLock } from "../src/update/update.lock.ts";
import { posixOnly } from "./test.platform.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

function writeLock(pid: number): void {
  mkdirSync(dirname(updateLockPath()), { recursive: true });
  writeFileSync(updateLockPath(), JSON.stringify({ pid, hostname: hostname(), startedAt: new Date().toISOString() }));
}

/** The pid of a process that has already exited (so it is certainly dead). */
async function deadPid(): Promise<number> {
  const proc = Bun.spawn([process.execPath, "--version"], { stdout: "ignore", stderr: "ignore" });
  await proc.exited;
  return proc.pid;
}

describe("the update lock", () => {
  test("a live holder blocks a second update with a 409-style conflict, and is not broken", async () => {
    writeLock(process.pid); // this process is alive
    expect(await updateLockHeld()).toBe(true);
    let ran = false;
    const err = await withUpdateLock(async () => void (ran = true)).catch((e: unknown) => e);
    expect(err).toMatchObject({ reason: "conflict", message: expect.stringContaining("an update is already running") });
    expect(ran).toBe(false);
    expect(JSON.parse(readFileSync(updateLockPath(), "utf8")).pid).toBe(process.pid); // still the holder's
  });

  test("a lock left by a dead process is stale: not held, and taken over", async () => {
    writeLock(await deadPid());
    expect(await updateLockHeld()).toBe(false);
    expect(await withUpdateLock(async () => JSON.parse(readFileSync(updateLockPath(), "utf8")).pid)).toBe(process.pid);
    expect(await updateLockHeld()).toBe(false); // released at the end
  });

  test("no lock: not held; a conflict raised inside the update is not reported as 'already running'", async () => {
    expect(await updateLockHeld()).toBe(false);
    await expect(withUpdateLock(async () => { throw Object.assign(new Error("sleep mode is on"), { reason: "conflict" }); })).rejects.toThrow("sleep mode is on");
  });

  test("two updates at once: one runs, the other is refused", async () => {
    const order: string[] = [];
    const first = withUpdateLock(async () => { order.push("first"); await Bun.sleep(150); });
    await Bun.sleep(20);
    await expect(withUpdateLock(async () => void order.push("second"))).rejects.toThrow("already running");
    await first;
    expect(order).toEqual(["first"]);
  });

  posixOnly("a process id on this host").test("the dashboard's helper refuses while another update holds the lock, and leaves that update's state file alone", async () => {
    writeLock(process.pid);
    const state = join(home.home, "run", "update-state.json");
    mkdirSync(dirname(state), { recursive: true });
    writeFileSync(state, '{"winner":true}');
    await expect(updateHelperMain(state, { awaitDashboard: false, probeUrl: undefined })).rejects.toThrow("an update is already running");
    expect(readFileSync(state, "utf8")).toBe('{"winner":true}');
  });
});

describe("an agent can't drive the update API from its shell", () => {
  const asks = (command: string) => shellCalls(command, "sh").some((c) => changesProtection(c, true, undefined));
  test("a POST to /api/update/run is a protection change the hook asks about", () => {
    expect(asks("curl -X POST http://127.0.0.1:5757/api/update/run -H 'x-cm-token: abc'")).toBe(true);
    expect(asks(`bun -e 'await fetch("http://127.0.0.1:5757/api/update/run", { method: "POST" })'`)).toBe(true);
  });
  test("reading it is not", () => {
    expect(asks("curl -s http://127.0.0.1:5757/api/update")).toBe(false);
  });
});
