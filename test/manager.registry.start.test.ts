import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { orderPath, writeOrder } from "../src/policy/policy.orders.ts";
import { vaultDir } from "../src/host/vault.ts";
import { readOwned } from "../src/host/host.owned.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ExitInfo } from "../src/host/manager.registry.ts";
import { MIN, one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const project = (name = "proj") => projectIn(home.home, name);

describe("start and send", () => {
  test("one child carries several turns; the record is pinned and host-owned", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "the codeword is PELICAN" });
    expect(m.pinned).toBe(true);
    expect(s.cmds[0]).toContain("--session-id");
    expect(s.cmds[0]).toContain(m.id);
    expect(Object.keys(readOwned())).toEqual([m.id]);
    await s.turnEnd();
    await s.reg.send(m.id, "what is the codeword?", "u-2");
    await s.turnEnd("u-2");
    expect(s.cmds).toHaveLength(1);
    expect(s.evs().some((e) => e.type === "message" && e.text === "PELICAN")).toBe(true);
    expect(one(s.reg, m.id).status).toBe("waiting");
    expect(s.reg.status(m.id).workers).toEqual([]); // no Agent call, no workers
    const statuses = s.events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toContain("working");
  });

  test("the transcript path is recorded once Claude Code has written the session", async () => {
    const found = join(home.home, "session.jsonl"); // test-only
    const s = setup({ find: () => found });
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(one(s.reg, m.id).transcriptPath).toBe(found);
  });

  test("a transcript that is not on disk yet leaves the path null", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(one(s.reg, m.id).transcriptPath).toBeNull();
  });

  test("a relative or missing cwd is a 400", async () => {
    const s = setup();
    await expect(s.reg.start({ cwd: "relative/dir" })).rejects.toThrow("absolute path");
    await expect(s.reg.start({ cwd: join(home.home, "nope") })).rejects.toThrow("existing directory");
  });

  test("at the cap the oldest quiet manager is suspended to make room, and the start says so", async () => {
    const s = setup({ settings: { hostMaxManagers: 2 } });
    const a = await s.reg.start({ cwd: project("a") });
    s.clock.t += MIN;
    const b = await s.reg.start({ cwd: project("b") });
    expect(s.reg.takeRoomNote()).toBeNull();
    const c = await s.reg.start({ cwd: project("c") });
    expect(s.reg.takeRoomNote()).toBe(`suspended ${a.id} to make room`);
    expect(s.reg.takeRoomNote()).toBeNull(); // reported once
    expect([one(s.reg, a.id).pid, one(s.reg, a.id).exit?.reason]).toEqual([null, "reaped"]);
    expect([typeof one(s.reg, b.id).pid, typeof one(s.reg, c.id).pid]).toEqual(["number", "number"]);
  });

  test("at the cap with every manager busy, the start is a 409 and nothing is suspended", async () => {
    const s = setup({ settings: { hostMaxManagers: 2 } });
    const [a, b] = [await s.reg.start({ cwd: project("a"), prompt: "work" }), await s.reg.start({ cwd: project("b"), prompt: "work" })]; // turns still open
    const err = await s.reg.start({ cwd: project("c") }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toContain("every manager is busy");
    expect([typeof one(s.reg, a.id).pid, typeof one(s.reg, b.id).pid]).toEqual(["number", "number"]);
    expect(s.reg.takeRoomNote()).toBeNull();
  });

  test("a pinned project continues; separate starts an unpinned one; pin moves", async () => {
    const s = setup();
    const cwd = project();
    const a = await s.reg.start({ cwd });
    expect((await s.reg.start({ cwd })).id).toBe(a.id);
    expect(s.cmds).toHaveLength(1);
    const b = await s.reg.start({ cwd, separate: true });
    expect(b.id).not.toBe(a.id);
    expect(b.pinned).toBe(false);
    s.reg.pin(b.id, true);
    expect(one(s.reg, a.id).pinned).toBe(false);
    expect(one(s.reg, b.id).pinned).toBe(true);
    expect((await s.reg.start({ cwd })).id).toBe(b.id);
  });

  test("a new manager gets the permanent label '<machine> · <folder>'; a second of the same project gets ' 2'", async () => {
    const s = setup();
    const cwd = project("shop");
    const a = await s.reg.start({ cwd });
    const b = await s.reg.start({ cwd, separate: true });
    expect(one(s.reg, a.id).label).toMatch(/^\S+ · shop$/);
    expect(one(s.reg, b.id).label).toBe(`${one(s.reg, a.id).label} 2`);
    expect(one(s.reg, a.id).name).toBeUndefined(); // the label is not the owner's name
  });
});

describe("stop and resume", () => {
  test("stop suspends; the next send restores first, then resumes", async () => {
    const s = setup({ find: () => join(home.home, "session.jsonl") }); // test-only: Claude Code wrote the session
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    const stopped = await s.reg.stop(m.id);
    expect(stopped.status).toBe("suspended");
    expect(stopped.exit?.reason).toBe("owner");
    expect(stopped.pid).toBeNull();
    await s.reg.send(m.id, "back", "u-3");
    await s.turnEnd("u-3");
    expect(s.order).toEqual(["spawn", `restore ${m.id}`, "spawn"]);
    expect(s.cmds[1]).toContain("--resume");
    expect(s.cmds[1]).toContain(m.id);
  });

  test("resume restores and spawns without a turn; a live manager is left alone", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    await s.reg.resume(m.id);
    expect(s.order).toEqual(["spawn"]);
    await s.reg.stop(m.id);
    expect(one(s.reg, m.id).pid).toBeNull();
    expect((await s.reg.resume(m.id)).pid).toBeNumber();
    expect(s.order).toEqual(["spawn", `restore ${m.id}`, "spawn"]);
  });

  test("the exit hook sees the turn, open calls and the ring; recordExit updates the record and emits status", async () => {
    const s = setup({ fixture: "crash" });
    const infos: ExitInfo[] = [];
    s.reg.onChildExit((_m, _exit, info) => infos.push(info));
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.until(() => infos[0], "exit hook");
    expect(infos[0]).toMatchObject({ turnOpen: true, pendingApprovals: 0 });
    expect(infos[0]!.ring.snapshot().some((e) => e.type === "meta")).toBe(true);
    const exit = { code: 1, signal: null, at: new Date(T0).toISOString(), reason: "crash-loop" as const };
    expect(s.reg.recordExit(m.id, { exit, restarts: ["x"], status: "exited" })).toMatchObject({ exit, restarts: ["x"], status: "exited" });
    expect(s.events.at(-1)).toMatchObject({ type: "status", managerId: m.id, status: "exited" });
  });

  test("forget removes the record, its pin and its owned.json entry", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    await s.reg.forget(m.id);
    expect(s.reg.list()).toEqual([]);
    expect(readOwned()).toEqual({});
    expect(() => s.reg.status(m.id)).toThrow("not found");
  });

  test("forget removes the manager's host order", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    writeOrder(m.id, ["push"], { source: "host" });
    await s.reg.forget(m.id);
    expect(existsSync(orderPath(m.id)!)).toBe(false);
  });

  test("forget prunes the manager's vault copy", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    mkdirSync(vaultDir(), { recursive: true });
    for (const name of [`${m.id}.jsonl`, `${m.id}.meta.json`]) writeFileSync(join(vaultDir(), name), "{}\n");
    await s.reg.forget(m.id);
    expect(readdirSync(vaultDir())).toEqual([]);
  });

  test("forget stops the child first: a failed stop keeps the record; a failed file step is logged, not thrown", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    const reg = s.reg as unknown as { stopLocked: () => Promise<void>; syncOwned: () => void }; // test-only: protected steps
    const stopLocked = reg.stopLocked;
    reg.stopLocked = async () => { throw new Error("child would not stop"); };
    await expect(s.reg.forget(m.id)).rejects.toThrow("child would not stop");
    expect(one(s.reg, m.id)).toBeDefined(); // still tracked, so its child is not orphaned
    reg.stopLocked = stopLocked;
    reg.syncOwned = () => { throw new Error("disk full"); };
    await s.reg.forget(m.id);
    expect(s.reg.list()).toEqual([]);
    expect(await s.allExited()).toBe(true);
  });

  test("starting when claude is not on PATH is a 409 with the binary's name, not a 500", async () => {
    const s = setup({ childCmd: ["claude-not-installed-xyz"] });
    const err = await s.reg.start({ cwd: project() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err).toMatchObject({ reason: "conflict", message: expect.stringContaining("claude-not-installed-xyz") });
  });

  test("records from a previous run load as suspended, keeping their old status for recovery", () => {
    // saved before v0.6.1: no brainKey, which boot fills in from projectKey
    const rec = { id: "old-1", cwd: "/x", projectKey: "-x", agent: "manager", mode: "chat", pinned: true, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: 999, exit: null, restarts: [], status: "working" } as unknown as ManagerRecord;
    const s = setup({ state: { version: 1, managers: [rec], pins: { "-x": "old-1", "-gone": "missing" } } });
    expect(one(s.reg, "old-1")).toMatchObject({ status: "suspended", pid: null, pinned: true, brainKey: "-x" });
    expect(s.reg.bootStatus.get("old-1")).toBe("working");
    expect(readOwned()).toEqual({ "old-1": process.pid });
  });
});
