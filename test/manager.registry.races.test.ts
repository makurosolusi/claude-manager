import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { readOwned } from "../src/host/host.owned.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { WriterLocks } from "../src/host/host.writer.ts";
import { mcpConfigPath } from "../src/host/manager.registry.ts";
import { MIN, one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, isWin, posixOnly } from "./test.platform.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const project = (name = "proj") => projectIn(home.home, name);

describe("races, limits and shutdown", () => {
  test("stopAll finishes with a child that ignores SIGTERM: it is SIGKILLed", async () => {
    const stubborn = "process.on('SIGINT', () => {}); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const s = setup({ childCmd: ["bun", "-e", stubborn], timeouts: { sigintAfterMs: 100, sigtermAfterMs: 100, sigkillAfterMs: 100 } });
    const m = await s.reg.start({ cwd: project() });
    await Bun.sleep(300); // let bun install its handlers
    await s.reg.stopAll();
    expect(await s.children[0]!.exited).toMatchObject({ signal: isWin ? null : "SIGKILL", reason: "stopped" }); // Windows terminates; no signals
    expect(one(s.reg, m.id)).toMatchObject({ status: "suspended", pid: null });
    await expect(s.reg.send(m.id, "late", "u-late")).rejects.toThrow("host is shutting down");
    expect(s.children).toHaveLength(1);
  }, 15_000);

  test("a launch with an oversize prompt is a 400 and leaves no record or child", async () => {
    const s = setup();
    const err = await s.reg.start({ cwd: project(), prompt: "x".repeat(32 * 1024 + 1) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("invalid");
    expect(s.children).toHaveLength(0);
    expect(s.reg.list()).toEqual([]);
  });

  test("forget while a send is queued behind the lock leaves no child", async () => {
    const s = setup({ restoreDelayMs: 100 });
    const m = await s.reg.start({ cwd: project() });
    await s.reg.stop(m.id);
    const sending = s.reg.send(m.id, "hi", "u-1"); // restores (slow) and resumes under the lock
    const forgetting = s.reg.forget(m.id); // queued: stops the child the send spawns
    const late = s.reg.send(m.id, "again", "u-2"); // queued behind the forget: 404, nothing spawned
    await sending;
    await forgetting;
    await expect(late).rejects.toThrow("not found");
    expect(s.children).toHaveLength(2); // the start and the send's resume
    expect(s.reg.list()).toEqual([]);
    expect(await s.allExited()).toBe(true);
    expect(readOwned()).toEqual({});
  });

  test("concurrent starts cannot pass the cap", async () => {
    const s = setup({ settings: { hostMaxManagers: 2 } });
    const got = await Promise.allSettled(["a", "b", "c"].map((p) => s.reg.start({ cwd: project(p) })));
    expect(got.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(got.find((r) => r.status === "rejected")).toMatchObject({ reason: { reason: "conflict" } });
    expect(s.children).toHaveLength(2);
  });

  test("a reap that loses the lock to a send leaves the new turn running", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "the codeword is PELICAN" });
    await s.turnEnd();
    const sending = s.reg.send(m.id, "what is the codeword?", "u-2"); // takes the lock first
    expect(await s.reg.reapTick(new Date(s.clock.t + 31 * MIN))).toEqual([]);
    await sending;
    await s.turnEnd("u-2");
    expect(one(s.reg, m.id).pid).toBeNumber();
  });

  test("the recorded note survives a host restart", () => {
    let saved: HostState | undefined;
    const rec = { id: "n-1", cwd: "/x", projectKey: "-x", brainKey: "-x", agent: "manager", mode: "chat", pinned: false, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], status: "suspended" } as ManagerRecord;
    const first = setup({ state: { version: 1, managers: [rec], pins: {} }, save: (st) => void (saved = structuredClone(st)) });
    first.reg.recordExit("n-1", { exit: { code: 1, signal: null, at: new Date(T0).toISOString(), reason: "crash" }, note: "check the last step" });
    const second = setup({ state: saved });
    expect(second.reg.status("n-1").manager.note).toBe("check the last step");
  });

  // Windows matches a leftover by its Win32_Process row (a claude program, created after the record): crash.recovery tests.
  posixOnly("the leftover is found by the session id in its ps argv").test("a record whose child outlived the previous host gets it killed at boot", async () => {
    const id = "cccccccc-1111-4222-8333-444444444444"; // test-only
    const orphan = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)", "claude", "--resume", id], { detached: true, stdout: "ignore" });
    await Bun.sleep(300);
    const rec = { id, cwd: "/x", projectKey: "-x", brainKey: "-x", agent: "manager", mode: "chat", pinned: false, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: orphan.pid, exit: null, restarts: [], status: "waiting" } as ManagerRecord;
    const s = setup({ state: { version: 1, managers: [rec], pins: {} } });
    expect(s.reg.bootOrphans).toEqual([id]);
    await orphan.exited;
    expect(one(s.reg, id)).toMatchObject({ status: "suspended", pid: null });
  });
});

describe("writer lock and MCP config", () => {
  test("acquireWriter serializes per session, FIFO", async () => {
    const locks = new WriterLocks();
    const got: string[] = [];
    const r1 = await locks.acquireWriter("s");
    const p2 = locks.acquireWriter("s").then((r) => (got.push("2"), r));
    const p3 = locks.acquireWriter("s").then((r) => (got.push("3"), r));
    (await locks.acquireWriter("other"))();
    await Bun.sleep(5);
    expect(got).toEqual([]);
    r1();
    (await p2)();
    (await p3)();
    expect(got).toEqual(["2", "3"]);
    expect(locks.isLocked("s")).toBe(false);
  });

  test("the MCP config is 0600 and runs mcp serve for this manager", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    const path = mcpConfigPath(m.id);
    expectMode(path, 0o600);
    expectMode(join(path, ".."), 0o700);
    const cm = JSON.parse(readFileSync(path, "utf8")).mcpServers.cm;
    expect(cm.command).toBe(process.execPath);
    expect(cm.args.slice(-4)).toEqual(["mcp", "serve", "--manager", m.id]);
    expect(cm.args.some((a: string) => a.endsWith("cli.ts"))).toBe(true);
    const i = s.cmds[0]!.indexOf("--mcp-config");
    expect(s.cmds[0]![i + 1]).toBe(path);
  });
});
