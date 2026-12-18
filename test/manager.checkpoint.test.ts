import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { markHostRestarts } from "../src/host/crash.resume.ts";
import { HANDOFF_VERSION, type ChildSnapshot, type HandoffFile } from "../src/host/host.handoff.types.ts";
import type { HostState } from "../src/host/host.types.ts";
import { answeredRequests, checkpointPath, scheduleCheckpoint } from "../src/host/manager.checkpoint.ts";
import { loadHandoffs } from "../src/host/manager.reattach.ts";
import type { LiveChild } from "../src/host/manager.types.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A host killed without a handoff (autopilot's forced restart of a frozen host): the next host adopts each chat child
// from the checkpoint the old host kept current, never a reused pid, and resumes a child that died at most once.

const tmp = useTempHome();
const pids: number[] = [];
const procs: Bun.Subprocess[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  const killed = pids.splice(0);
  for (const pid of killed) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
  // SIGKILL is delivered asynchronously: the process still shows in /proc (Linux, under load) when the next test's leak
  // guard scans the HOME, which then fails it. Wait until each is really gone.
  for (const pid of killed) {
    for (const end = Date.now() + 5000; alive(pid); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`pid ${pid} still running 5 s after SIGKILL`);
  }
});

const readCheckpoint = (id: string) => JSON.parse(readFileSync(checkpointPath(id), "utf8")) as HandoffFile;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
};

/** A host with one echoing child and one turn written, then killed: it stops reading and leaves no handoff.json. */
async function killedHost() {
  let saved: HostState | null = null;
  const save = (s: HostState) => void (saved = structuredClone(s));
  const r1 = setup({ save });
  Object.assign(r1.env, { FAKE_CLAUDE_ECHO: "1" });
  const rec = await r1.reg.start({ cwd: projectIn(tmp.home, "p1") });
  const pid = one(r1.reg, rec.id).pid!;
  pids.push(pid);
  const uuid = crypto.randomUUID();
  await r1.reg.send(rec.id, "one", uuid);
  await r1.until(() => (r1.evs().some((e) => e.type === "user" && e.uuid === uuid) ? true : undefined), "the echo");
  const ckpt = readCheckpoint(rec.id);
  // The stand-in for SIGKILL of a frozen host: its reading stops, and the handoff it would write never exists.
  regs.splice(regs.indexOf(r1.reg), 1);
  await r1.reg.handoffAll();
  rmSync(childPaths(rec.id).handoff);
  return { rec, pid, uuid, ckpt, save, saved: () => saved! };
}

describe("checkpoint", () => {
  test("is written at spawn and rewritten when a turn is sent", async () => {
    const r = setup();
    Object.assign(r.env, { FAKE_CLAUDE_ECHO: "1" });
    const rec = await r.reg.start({ cwd: projectIn(tmp.home, "p1") });
    await r.until(() => (existsSync(checkpointPath(rec.id)) ? true : undefined), "the spawn checkpoint");
    expect(readCheckpoint(rec.id)).toMatchObject({ id: rec.id, pid: one(r.reg, rec.id).pid!, turnOpen: false, unechoed: [] });
    const uuid = crypto.randomUUID();
    await r.reg.send(rec.id, "hello", uuid);
    await r.until(() => (readCheckpoint(rec.id).turnOpen ? true : undefined), "the send checkpoint");
    expect(readCheckpoint(rec.id)).toMatchObject({ turnOpen: true, unechoed: [{ uuid }] });
  });

  test("a forced restart: the next host adopts the live child from it, once; the child keeps working", async () => {
    const k = await killedHost();
    expect(k.ckpt.unechoed.map((u) => u.uuid)).toEqual([k.uuid]);
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(r2.reg.bootOrphans).toEqual([]); // not reaped
    markHostRestarts(r2.reg);
    expect(one(r2.reg, k.rec.id).note).toBeUndefined(); // nothing was cut
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 1, resumed: 0, lost: 0 });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 1, resumed: 0 }); // idempotent: never adopted twice
    expect(one(r2.reg, k.rec.id).pid).toBe(k.pid);
    expect(alive(k.pid)).toBe(true);
    const two = crypto.randomUUID();
    await r2.reg.send(k.rec.id, "two", two);
    await r2.until(() => (r2.evs().some((e: UiEvent) => e.type === "user" && e.uuid === two) ? true : undefined), "the echo under the new host");
  }, 20_000);

  test("a child that died with the host is resumed through its exit once; a later boot does not again", async () => {
    const k = await killedHost();
    process.kill(k.pid, "SIGKILL");
    await Bun.sleep(100);
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 1 });
    await r2.until(() => (one(r2.reg, k.rec.id).pid === null ? true : undefined), "the exit of the dead child");
    expect(existsSync(childPaths(k.rec.id).dir)).toBe(false);
    regs.splice(regs.indexOf(r2.reg), 1);
    const r3 = setup({ state: k.saved(), save: k.save });
    expect(await r3.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 0 });
    expect(r3.reg.bootOrphans).toEqual([]);
  }, 20_000);

  test("a reused pid running another command is never adopted nor signalled", async () => {
    const k = await killedHost();
    const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], { stdout: "ignore", stderr: "ignore" });
    procs.push(other);
    writeFileSync(checkpointPath(k.rec.id), JSON.stringify({ ...k.ckpt, pid: other.pid }));
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0 });
    expect(one(r2.reg, k.rec.id).pid).not.toBe(other.pid);
    expect(alive(other.pid)).toBe(true);
  }, 20_000);

  test("our child under its pid but with another start time is not adopted; the manager comes back without it", async () => {
    const k = await killedHost();
    writeFileSync(checkpointPath(k.rec.id), JSON.stringify({ ...k.ckpt, startMs: k.ckpt.startMs - 60_000 }));
    const r2 = setup({ state: k.saved(), save: k.save });
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 1 });
    expect(one(r2.reg, k.rec.id)).toMatchObject({ pid: null, status: "suspended", exit: { reason: "host-restart" } });
  }, 20_000);
});

const snapOf = (n: number, over: Partial<ChildSnapshot> = {}): ChildSnapshot => ({
  offset: n, errOffset: 0, ring: [], mapState: { msgId: "", unknown: 0 }, openCalls: [], pending: [], sessionId: "s", permissionMode: "default",
  capabilities: null, stderrTail: "", unechoed: [], ...over,
});
const writeMeta = (id: string) => {
  mkdirSync(childPaths(id).dir, { recursive: true });
  writeFileSync(childPaths(id).meta, JSON.stringify({ pid: 999_999, startMs: 7 })); // test-only pid
};

describe("checkpoint writes", () => {
  test("a burst of sends keeps one write in flight and the latest state lands", async () => {
    const id = crypto.randomUUID();
    writeMeta(id);
    let state = 0;
    const live = { child: { checkpoint: () => snapOf(state) }, turnOpen: true, activeAt: 1,
      workers: new WorkerRegistry({ managerId: id, now: () => 0, writeUnsafe: () => undefined }) } as unknown as LiveChild;
    let inFlight = 0;
    let maxInFlight = 0;
    const bodies: number[] = [];
    const write = async (_path: string, data: string) => {
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      await Bun.sleep(20);
      bodies.push((JSON.parse(data) as HandoffFile).offset);
      inFlight--;
    };
    for (state = 1; state <= 10; state++) {
      scheduleCheckpoint(id, live, { current: () => true, approvalIds: () => ({}), log: (l) => { throw new Error(l); }, write });
      await Bun.sleep(2);
    }
    state = 10;
    for (let i = 0; i < 100 && bodies.at(-1) !== 10; i++) await Bun.sleep(10);
    expect(maxInFlight).toBe(1);
    expect(bodies.at(-1)).toBe(10);
    expect(bodies.length).toBeLessThan(10); // coalesced: older bodies waiting behind a write were replaced
  });

  test("a write racing the child's exit (its chat dir gone) is dropped without an error", async () => {
    const id = crypto.randomUUID();
    writeMeta(id);
    const logs: string[] = [];
    const live = { child: { checkpoint: () => snapOf(1) }, turnOpen: false, activeAt: 1,
      workers: new WorkerRegistry({ managerId: id, now: () => 0, writeUnsafe: () => undefined }) } as unknown as LiveChild;
    scheduleCheckpoint(id, live, { current: () => true, approvalIds: () => ({}), log: (l) => void logs.push(l),
      write: async (path, data) => {
        rmSync(childPaths(id).dir, { recursive: true, force: true }); // the child exits while the write runs
        await writeFile(path, data);
      } });
    await Bun.sleep(50);
    expect(logs).toEqual([]);
    expect(existsSync(childPaths(id).dir)).toBe(false);
  });
});

describe("boot from a checkpoint", () => {
  test("a stale checkpoint next to handoff.json loses: the handoff is used", () => {
    const id = crypto.randomUUID();
    writeMeta(id);
    const file = (offset: number): HandoffFile => ({ ...snapOf(offset), v: HANDOFF_VERSION, id, pid: 999_999, startMs: 7, notified: [], turnOpen: false, activeAt: 1, savedAt: 2 });
    writeFileSync(checkpointPath(id), JSON.stringify(file(7)));
    writeFileSync(childPaths(id).handoff, JSON.stringify(file(42)));
    expect(loadHandoffs([{ id }], () => undefined).get(id)?.offset).toBe(42);
  });

  test("an approval the old host answered in the gap is not raised again; an unanswered one is", async () => {
    const id = crypto.randomUUID();
    writeMeta(id);
    const p = childPaths(id);
    const ask = (rid: string) => JSON.stringify({ type: "control_request", request_id: rid, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
    writeFileSync(p.out, `${ask("answered-1")}\n${ask("open-2")}\n`);
    writeFileSync(p.err, "");
    writeFileSync(p.inFifo, ""); // a plain file stands in for the FIFO: this child is dead, nothing is written
    writeFileSync(p.inLog, `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "answered-1", response: { behavior: "allow" } } })}\n`);
    expect([...answeredRequests(id)]).toEqual(["answered-1"]);
    const child = ChatProcess.reattach(id, 999_999, snapOf(0, { pending: [{ requestId: "answered-1" } as never] }), false, undefined, answeredRequests(id));
    const raised: string[] = [];
    child.onPermission((r) => void raised.push(r.requestId));
    expect(child.pendingPermissions()).toEqual([]); // restored from the checkpoint, but answered: dropped
    await child.exited;
    expect(raised).toEqual(["open-2"]);
  });
});
