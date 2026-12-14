import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { markHostRestarts } from "../src/host/crash.resume.ts";
import { PTY_DRAIN_MAX_MS } from "../src/host/host.busy.ts";
import { HANDOFF_VERSION, type ChildSnapshot, type HandoffFile } from "../src/host/host.handoff.types.ts";
import type { HostState } from "../src/host/host.types.ts";
import { WriterLocks } from "../src/host/host.writer.ts";
import { handoffChildren, loadHandoffs, PTY_QUIET_POLL_MS, reattachChildren, requeueNote } from "../src/host/manager.reattach.ts";
import type { LiveChild } from "../src/host/manager.types.ts";
import { MIN, one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { HOST_RESTART_NOTE } from "../src/host/crash.recovery.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { useTempHome } from "./test.home.ts";

const tmp = useTempHome();

const snap = (over: Partial<ChildSnapshot> = {}): ChildSnapshot => ({
  offset: 42, errOffset: 0, ring: [], mapState: { msgId: "", unknown: 0 }, openCalls: [], pending: [], sessionId: "s", permissionMode: "default",
  capabilities: null, stderrTail: "", unechoed: [], ...over,
});
const fileOf = (id: string, over: Partial<HandoffFile> = {}): HandoffFile => ({
  ...snap(), v: HANDOFF_VERSION, id, pid: 999_999, startMs: 1, notified: [], turnOpen: true, activeAt: 5, savedAt: 6, ...over,
});
const writeMeta = (id: string, pid: number) => {
  mkdirSync(childPaths(id).dir, { recursive: true });
  writeFileSync(childPaths(id).meta, JSON.stringify({ pid, startMs: 7 }));
};
const fakeLive = (child: Partial<ChatProcess>) =>
  ({ child: child as ChatProcess, turnOpen: true, activeAt: 3, workers: new WorkerRegistry({ managerId: "m", now: () => 0, writeUnsafe: () => undefined }) }) as unknown as LiveChild;

describe("requeueNote", () => {
  test("over the cap it keeps the beginning (the header and the oldest message) and says the rest was cut", () => {
    const note = requeueNote("owner note", ["first message", "y".repeat(20_000)]);
    expect(note.length).toBeLessThanOrEqual(8 * 1024);
    expect(note).toStartWith("owner note\n\n[claude-manager] These messages reached your previous session");
    expect(note).toContain("first message");
    expect(note).toEndWith("check the conversation before redoing anything)");
  });
});

describe("handoffChildren (fake children, fake clock)", () => {
  test("writes handoff.json for a drained child, cuts one that did not drain, and never signals", async () => {
    const [ok, slow] = [crypto.randomUUID(), crypto.randomUUID()];
    writeMeta(ok, 111);
    writeMeta(slow, 222);
    const signals: string[] = [];
    const live = new Map([
      [ok, fakeLive({ pid: 111, handoff: async () => snap({ pending: [{ requestId: "r1" } as never] }), stop: async () => (signals.push(ok), null as never) })],
      [slow, fakeLive({ pid: 222, handoff: async () => null, stop: async () => (signals.push(slow), null as never) })],
    ]);
    const sum = await handoffChildren({ live, terms: () => [], stopWhenQuiet: async () => true, log: () => undefined });
    expect(sum.handedOff).toEqual([ok]);
    expect(sum.cut).toEqual([slow]);
    expect(signals).toEqual([]);
    const f = JSON.parse(readFileSync(childPaths(ok).handoff, "utf8")) as HandoffFile;
    expect(f).toMatchObject({ v: HANDOFF_VERSION, id: ok, pid: 111, startMs: 7, offset: 42, notified: ["r1"], turnOpen: true, activeAt: 3, workers: { recs: [], stopCalls: [] } });
    expect(existsSync(childPaths(slow).handoff)).toBe(false);
  });

  test("a terminal child busy past PTY_DRAIN_MAX_MS is cut; a quiet one is stopped", async () => {
    const clock = { t: 0 };
    let checks = 0;
    const sum = await handoffChildren(
      { live: new Map(), terms: () => ["busy", "quiet"], stopWhenQuiet: async (id) => (checks++, id === "quiet"), log: () => undefined },
      { now: () => clock.t, sleep: async (ms) => void (clock.t += ms) },
    );
    expect(sum.cut).toEqual(["busy"]);
    expect(sum.ms).toBe(PTY_DRAIN_MAX_MS);
    expect(sum.stopped).toEqual(["quiet"]);
    expect(checks).toBe(2 + PTY_DRAIN_MAX_MS / PTY_QUIET_POLL_MS);
  });
});

describe("boot", () => {
  test("loadHandoffs keeps valid files of known records and removes every other chat dir", () => {
    const [good, stale, noFile, bad] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const id of [good, stale, noFile, bad]) writeMeta(id, 1);
    writeFileSync(childPaths(good).handoff, JSON.stringify(fileOf(good)));
    writeFileSync(childPaths(stale).handoff, JSON.stringify(fileOf(stale)));
    writeFileSync(childPaths(bad).handoff, JSON.stringify({ ...fileOf(bad), v: 99 }));
    const got = loadHandoffs([{ id: good }, { id: noFile }, { id: bad }], () => undefined);
    expect([...got.keys()]).toEqual([good]);
    for (const id of [stale, noFile, bad]) expect(existsSync(childPaths(id).dir)).toBe(false);
    expect(loadHandoffs([{ id: good }], () => undefined, "win32").size).toBe(0);
  });

  test("reattachChildren adopts live and dead children, removes the file; a failed adoption is stopped and resumed, lost only if that fails too", async () => {
    const [live, dead, gone, stuck] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const id of [live, dead, gone, stuck]) writeMeta(id, 1);
    const files = new Map([[live, fileOf(live)], [dead, fileOf(dead)], [gone, fileOf(gone)], [stuck, fileOf(stuck, { unechoed: [{ uuid: "u", text: "t" }] })]]);
    for (const [id, f] of files) writeFileSync(childPaths(id).handoff, JSON.stringify(f));
    const adopted: [string, boolean][] = [];
    const failed: [string, boolean][] = [];
    const report = await reattachChildren({
      handoffs: files, locks: new WriterLocks(), log: () => undefined,
      find: (id) => (id === gone || id === stuck ? null : ({ id } as never)),
      identity: (f) => (f.id === live ? "same" : "none"),
      reattach: (f, alive) => (adopted.push([f.id, alive]), { pid: f.pid } as ChatProcess),
      adopt: () => undefined,
      fail: (id, _f, rec) => {
        failed.push([id, rec !== null]);
        if (id === stuck) throw new Error("kill failed");
      },
    });
    expect(adopted).toEqual([[live, true], [dead, false]]);
    expect(failed).toEqual([[gone, false], [stuck, false]]);
    expect(report).toMatchObject({ reattached: 1, resumed: 2, lost: 1 });
    for (const id of [live, dead, gone, stuck]) expect(existsSync(childPaths(id).handoff)).toBe(false);
  });
});

test("reattachChildren never adopts on a guess: a process with our marker but another start time is stopped and resumed", async () => {
  const id = crypto.randomUUID();
  writeMeta(id, 1);
  const failed: string[] = [];
  const report = await reattachChildren({
    handoffs: new Map([[id, fileOf(id)]]), locks: new WriterLocks(), log: () => undefined, find: (x) => ({ id: x }) as never,
    identity: () => "marked", reattach: () => { throw new Error("must not adopt"); }, adopt: () => undefined, fail: (x) => void failed.push(x),
  });
  expect(failed).toEqual([id]);
  expect(report).toMatchObject({ reattached: 0, resumed: 1, lost: 0 });
});

describe("registry handoff (real fake-claude child)", () => {
  test("the next registry adopts the child: not reaped, not marked as a host restart, no event lost or repeated", async () => {
    let saved: HostState | null = null;
    const save = (s: HostState) => void (saved = structuredClone(s));
    const r1 = setup({ save });
    Object.assign(r1.env, { FAKE_CLAUDE_ECHO: "1" });
    const rec = await r1.reg.start({ cwd: projectIn(tmp.home, "p1") });
    const sent = [crypto.randomUUID(), crypto.randomUUID()];
    await r1.reg.send(rec.id, "one", sent[0]!);
    const echoed = (evs: UiEvent[]) => evs.flatMap((e) => (e.type === "user" ? [e.uuid] : []));
    await r1.until(() => (echoed(r1.evs()).length === 1 ? true : undefined), "the first echo");
    const pid = one(r1.reg, rec.id).pid!;
    regs.splice(regs.indexOf(r1.reg), 1); // handed off: this host must not stop the child
    const sum = await r1.reg.handoffAll();
    expect(sum.handedOff).toEqual([rec.id]);
    expect(saved!.managers.find((m) => m.id === rec.id)?.status).toBe("working");

    const r2 = setup({ state: saved!, save });
    expect(r2.reg.bootOrphans).toEqual([]);
    markHostRestarts(r2.reg);
    expect(one(r2.reg, rec.id).note).toBeUndefined();
    const boot = await r2.reg.reattachAll();
    expect(boot).toMatchObject({ reattached: 1, resumed: 0, lost: 0 });
    expect(one(r2.reg, rec.id).pid).toBe(pid);
    process.kill(pid, 0); // still alive
    await r2.reg.send(rec.id, "two", sent[1]!);
    await r2.until(() => (echoed(r2.evs()).includes(sent[1]!) ? true : undefined), "the second echo");
    const all = [...echoed(r1.evs()), ...echoed(r2.evs())];
    expect(all.sort()).toEqual([...sent].sort());
    expect(r2.events.some((e) => e.type === "ev" && (e.ev as UiEvent).type === "user" && (e.ev as { uuid: string }).uuid === sent[0])).toBe(false); // no replayed fan-out
    regs.splice(0);
    await r2.reg.stopAll();
    expect(() => process.kill(pid, 0)).toThrow();
  }, 20_000);
});

const pids: number[] = [];
let rec2Id = "";
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
});
const req = (requestId: string) => ({ requestId, toolName: "Bash", input: { command: "ls" }, toolUseId: null, agentId: null, suggestions: [] });

/** A real child handed off by one registry (`before` runs on it first); `edit` changes its handoff.json before the next registry boots on the saved state. */
async function handedOff(edit: (f: HandoffFile) => void = () => undefined, before?: (r1: ReturnType<typeof setup>, id: string) => Promise<void>) {
  let saved: HostState | null = null;
  const save = (st: HostState) => void (saved = structuredClone(st));
  const r1 = setup({ save });
  Object.assign(r1.env, { FAKE_CLAUDE_ECHO: "1" });
  const rec = await r1.reg.start({ cwd: projectIn(tmp.home, "p1") });
  const pid = one(r1.reg, rec.id).pid!;
  pids.push(pid);
  await r1.until(() => (r1.evs().some((e) => e.type === "message") ? true : undefined), "a tick");
  await before?.(r1, rec.id);
  regs.splice(regs.indexOf(r1.reg), 1); // handed off: this registry must not stop the child
  expect((await r1.reg.handoffAll()).handedOff).toEqual([rec.id]);
  const path = childPaths(rec.id).handoff;
  const f = JSON.parse(readFileSync(path, "utf8")) as HandoffFile;
  edit(f);
  writeFileSync(path, JSON.stringify(f));
  return { r1, r2: setup({ state: saved!, save }), rec, pid };
}

describe("adoption details", () => {
  const working = new WorkerRegistry({ managerId: "m", now: () => T0, writeUnsafe: () => undefined });
  working.onEvent({ type: "message", msgId: "m1", text: "", toolUses: [{ id: "toolu_1", name: "Agent", input: { run_in_background: true, description: "build", prompt: "p" } }] });
  const idleAt = new Date(T0 + MANAGERS_DEFAULTS.hostIdleSuspendMin * MIN + 1);

  test("an adopted manager keeps its running workers and is not reaped; without them the same idle child is", async () => {
    const { r2, rec } = await handedOff((f) => Object.assign(f, { workers: working.save(), activeAt: T0, turnOpen: false }));
    await r2.reg.reattachAll();
    expect(r2.reg.status(rec.id).workers.map((w) => w.status)).toEqual(["running"]);
    expect(await r2.reg.reapTick(idleAt)).toEqual([]);
    const plain = await handedOff((f) => Object.assign(f, { activeAt: T0, turnOpen: false }));
    await plain.r2.reg.reattachAll();
    expect(await plain.r2.reg.reapTick(idleAt)).toEqual([plain.rec.id]);
  }, 20_000);

  test("approvals announced before the handoff are restored without a second approval event; others are announced", async () => {
    const { r2, rec } = await handedOff((f) => Object.assign(f, { pending: [req("r-old"), req("r-new")], notified: ["r-old"] }));
    await r2.reg.reattachAll();
    expect(r2.approvals.pending().filter((a) => a.managerId === rec.id).map((a) => a.requestId).sort()).toEqual(["r-new", "r-old"]);
    expect(r2.events.flatMap((e) => (e.type === "approval" ? [(e.approval as { requestId: string }).requestId] : []))).toEqual(["r-new"]);
  }, 20_000);

  test("an approval raised before the handoff keeps its id: answered by that id after adopt, the answer reaches the child", async () => {
    let oldId = "";
    const { r2, rec } = await handedOff(undefined, async (r1, id) => {
      const ask = { type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } };
      appendFileSync(childPaths(id).out, `${JSON.stringify(ask)}\n`); // as if the child asked: the host reads its out file
      oldId = (await r1.approval()).id;
    });
    expect(JSON.parse(readFileSync(childPaths(rec.id).handoff, "utf8")).approvalIds).toEqual({ "r-1": oldId });
    await r2.reg.reattachAll();
    expect(r2.approvals.get(oldId)).toMatchObject({ status: "pending", requestId: "r-1", managerId: rec.id });
    r2.approvals.answer(oldId, "owner", "allow"); // what a Telegram or dashboard button sent before the handoff does
    await r2.until(() => (readFileSync(childPaths(rec.id).inLog, "utf8").includes('"request_id":"r-1"') ? true : undefined), "the answer on the child's stdin");
    expect(r2.events.some((e) => e.type === "approval")).toBe(false); // announced before: no second fan-out
  }, 20_000);

  test("a forced stop after the handoff (SIGTERM, Ctrl-C) never kills a handed-off child", async () => {
    const { r1, r2, pid } = await handedOff();
    await r1.reg.killAll(500);
    process.kill(pid, 0); // still alive
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 1 });
  }, 20_000);

  test("an approval the child raises during the gap is filed and announced by the next host", async () => {
    const ask = { type: "control_request", request_id: "r-gap", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } };
    const { r2, rec } = await handedOff(() => appendFileSync(childPaths(rec2Id).out, `${JSON.stringify(ask)}\n`), async (_r1, id) => void (rec2Id = id));
    await r2.reg.reattachAll();
    const a = await r2.approval();
    expect(a).toMatchObject({ requestId: "r-gap", managerId: rec.id, status: "pending" });
    expect(one(r2.reg, rec.id).status).toBe("needs_you");
  }, 20_000);

  test("a failed adoption stops the child and resumes the manager with the host-restart note; nothing is lost", async () => {
    const { r2, rec, pid } = await handedOff((f) => Object.assign(f, { unechoed: [{ uuid: "u1", text: "unread turn" }] }));
    rmSync(childPaths(rec.id).inFifo); // the new host cannot open the child's stdin
    expect(await r2.reg.reattachAll()).toMatchObject({ reattached: 0, resumed: 1, lost: 0 });
    // This test process spawned the child, so it lingers as a zombie until the event loop reaps it.
    await r2.until(() => { try { process.kill(pid, 0); return undefined; } catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH" || undefined; } }, "the child's death");
    const m = one(r2.reg, rec.id);
    expect(m).toMatchObject({ status: "suspended", pid: null });
    expect(m.exit?.reason).toBe("host-restart");
    expect(m.note).toContain(HOST_RESTART_NOTE);
    expect(m.note).toContain("unread turn");
  }, 20_000);
});
