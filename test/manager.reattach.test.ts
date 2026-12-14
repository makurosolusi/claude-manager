import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { markHostRestarts } from "../src/host/crash.resume.ts";
import { PTY_DRAIN_MAX_MS } from "../src/host/host.busy.ts";
import { HANDOFF_VERSION, type ChildSnapshot, type HandoffFile } from "../src/host/host.handoff.types.ts";
import type { HostState } from "../src/host/host.types.ts";
import { WriterLocks } from "../src/host/host.writer.ts";
import { handoffChildren, loadHandoffs, PTY_QUIET_POLL_MS, reattachChildren } from "../src/host/manager.reattach.ts";
import type { LiveChild } from "../src/host/manager.types.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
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
const fakeLive = (child: Partial<ChatProcess>) => ({ child: child as ChatProcess, turnOpen: true, activeAt: 3 }) as unknown as LiveChild;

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
    expect(f).toMatchObject({ v: HANDOFF_VERSION, id: ok, pid: 111, startMs: 7, offset: 42, notified: ["r1"], turnOpen: true, activeAt: 3 });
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

  test("reattachChildren adopts live and dead children, removes the file, and counts a failed adoption's unread turns as lost", async () => {
    const [live, dead, gone] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const id of [live, dead, gone]) writeMeta(id, 1);
    const files = new Map([[live, fileOf(live)], [dead, fileOf(dead)], [gone, fileOf(gone, { unechoed: [{ uuid: "u", text: "t" }] })]]);
    for (const [id, f] of files) writeFileSync(childPaths(id).handoff, JSON.stringify(f));
    const adopted: [string, boolean][] = [];
    const report = await reattachChildren({
      handoffs: files, locks: new WriterLocks(), log: () => undefined,
      find: (id) => (id === gone ? null : ({ id } as never)),
      alive: (f) => f.id === live,
      reattach: (f, alive) => (adopted.push([f.id, alive]), { pid: f.pid } as ChatProcess),
      adopt: () => undefined,
    });
    expect(adopted).toEqual([[live, true], [dead, false]]);
    expect(report).toMatchObject({ reattached: 1, resumed: 1, lost: 1 });
    for (const id of [live, dead, gone]) expect(existsSync(childPaths(id).handoff)).toBe(false);
  });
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
