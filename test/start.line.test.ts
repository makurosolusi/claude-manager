import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import type { HostState } from "../src/host/host.types.ts";
import { ownerSaid } from "../src/host/owner.words.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const project = (name: string) => projectIn(home.home, name);
/** A child that never ends its turn: its place stays taken until it is stopped. */
const BUSY = ["bun", "-e", "process.stdin.on('data', () => {}); setInterval(() => {}, 1000);"];
const his = { ownerTry: true };

/** One place, taken by `a`; `b`, `c`, `d` are asleep. */
async function onePlace(o: Parameters<typeof setup>[0] = {}) {
  let saved: HostState | undefined;
  const s = setup({ settings: { hostMaxManagers: 1 }, childCmd: BUSY, save: (st) => (saved = structuredClone(st)), ...o });
  const ids: string[] = [];
  for (const p of ["b", "c", "d", "a"]) {
    const m = await s.reg.start({ cwd: project(p) });
    ids.push(m.id);
    if (p !== "a") await s.reg.stop(m.id);
  }
  const [b, c, d, a] = ids as [string, string, string, string];
  await s.reg.send(a, "work", "u-a", "owner", [], "owner", his);
  return { ...s, a, b, c, d, state: () => saved! };
}
const send = (s: Awaited<ReturnType<typeof onePlace>>, id: string, uuid: string) => s.reg.send(id, `say ${uuid}`, uuid, "owner", [], "owner", his);
const before = (s: { reg: ReturnType<typeof setup>["reg"] }, id: string) => one(s.reg, id).waitsBefore;

describe("the line for a free place", () => {
  test("his messages wait in order, survive a host restart and start one by one, each once", async () => {
    const s = await onePlace();
    await send(s, s.b, "u-b");
    await send(s, s.c, "u-c");
    await send(s, s.d, "u-d");
    await send(s, s.b, "u-b"); // asked again
    expect([s.b, s.c, s.d].map((id) => before(s, id))).toEqual([0, 1, 2]);
    expect(one(s.reg, s.b).line).toHaveLength(1);
    expect(managerStatus(one(s.reg, s.c), T0).label).toBe("Waits for a free place (1 before it)");
    const state = s.state();
    await s.reg.stopAll();

    const next = setup({ settings: { hostMaxManagers: 1 }, childCmd: BUSY, state });
    await next.reg.reattachAll();
    await next.until(() => (one(next.reg, s.b).line ? undefined : true), "b started");
    expect(one(next.reg, s.b).status).toBe("working");
    expect([before(next, s.c), before(next, s.d)]).toEqual([0, 1]);
    expect(next.cmds).toHaveLength(1);
    await next.reg.stop(s.b);
    await next.until(() => (one(next.reg, s.c).line ? undefined : true), "c started");
    expect(before(next, s.d)).toBe(0);
    await Bun.sleep(50);
    expect(next.cmds).toHaveLength(2);
  }, 15_000);

  test("his words keep the time he sent them, not the time the message leaves the line", async () => {
    const s = await onePlace();
    await send(s, s.b, "u-b");
    const sent = ownerSaid(s.b);
    expect(sent.map((w) => w.text)).toEqual(["say u-b"]);
    await Bun.sleep(20);
    await s.reg.stop(s.a);
    await s.until(() => (one(s.reg, s.b).status === "working" ? true : undefined), "b at work");
    expect(ownerSaid(s.b)).toEqual(sent);
  });

  test("taken back or stopped, it leaves the line and never starts", async () => {
    const s = await onePlace();
    await send(s, s.b, "u-b");
    await send(s, s.c, "u-c");
    await send(s, s.d, "u-d");
    expect(await s.reg.takeBack(s.b, "u-b")).toBe(true);
    await s.reg.stop(s.c);
    expect(one(s.reg, s.b).line).toBeUndefined();
    expect(one(s.reg, s.c).waitsBefore).toBeUndefined();
    expect(before(s, s.d)).toBe(0);
    await s.reg.stop(s.a);
    await s.until(() => (one(s.reg, s.d).line ? undefined : true), "d started");
    expect(one(s.reg, s.b).pid).toBeNull();
    expect(one(s.reg, s.c).pid).toBeNull();
  });

  test("his messages go before jobs and app turns", async () => {
    const s = await onePlace();
    await expect(s.reg.send(s.c, "reminder", "u-app")).rejects.toThrow("cap reached");
    await send(s, s.b, "u-b");
    await s.reg.stop(s.a);
    await expect(s.reg.send(s.c, "reminder", "u-app")).rejects.toBeInstanceOf(CliError);
    await expect(s.reg.start({ cwd: project("job"), separate: true, unattended: true })).rejects.toThrow("cap reached");
    await s.until(() => (one(s.reg, s.b).line ? undefined : true), "b started");
    expect(one(s.reg, s.b).status).toBe("working");
  });

  test("a spending pause makes it wait, not fail, and lets others pass", async () => {
    const paused = new Set<string>();
    const s = await onePlace({ paused: (id) => paused.has(id) });
    await send(s, s.b, "u-b");
    await send(s, s.c, "u-c");
    paused.add(s.b);
    await s.reg.stop(s.a);
    await s.until(() => (one(s.reg, s.c).line ? undefined : true), "c started");
    expect(one(s.reg, s.b)).toMatchObject({ pid: null, line: [{ uuid: "u-b" }] });
    expect(one(s.reg, s.b).note).toBeUndefined();
    await s.reg.stop(s.c);
    await Bun.sleep(50);
    expect(one(s.reg, s.b).pid).toBeNull();
    paused.clear();
    await s.reg.reapTick();
    await s.until(() => (one(s.reg, s.b).line ? undefined : true), "b started");
  });

  test("it leaves the saved line before it is written to the child, and returns when the write fails", async () => {
    const s = await onePlace();
    await send(s, s.b, "u-b");
    const real = ChatProcess.prototype.send;
    const savedAtWrite: HostState[] = [];
    let fail = true;
    const spy = spyOn(ChatProcess.prototype, "send").mockImplementation(function (this: ChatProcess, ...args) {
      savedAtWrite.push(structuredClone(s.state()));
      if (fail) throw new Error("pipe closed");
      return real.apply(this, args);
    });
    const savedLine = (st: HostState) => st.managers.find((m) => m.id === s.b)!.line;
    try {
      await s.reg.stop(s.a);
      await s.until(() => (savedAtWrite.length ? true : undefined), "a write");
      await Bun.sleep(20);
      expect(savedLine(savedAtWrite[0]!)).toBeUndefined();
      expect(savedLine(s.state())).toMatchObject([{ uuid: "u-b" }]);
      expect(one(s.reg, s.b).note).toBeUndefined();
      fail = false;
      await s.reg.reapTick();
      await s.until(() => (one(s.reg, s.b).line ? undefined : true), "b sent");
      expect(savedAtWrite.map(savedLine)).toEqual([undefined, undefined]);
    } finally {
      spy.mockRestore();
    }

    // A host that dies right after the write reads this state: nothing is left to send a second time.
    const next = setup({ settings: { hostMaxManagers: 1 }, childCmd: BUSY, state: savedAtWrite[1]! });
    await next.reg.reattachAll();
    await Bun.sleep(50);
    expect(next.cmds).toHaveLength(0);
    // The child never read it: the unread recovery keeps it when that child ends.
    await s.reg.stop(s.b);
    expect(one(s.reg, s.b).unread?.uuids).toContain("u-b");
  });

  test("a new chat with his prompt is accepted and waits", async () => {
    const s = await onePlace();
    const m = await s.reg.start({ cwd: project("new"), prompt: "hello", ownerTry: true });
    expect(m).toMatchObject({ pid: null, status: "suspended", waitsBefore: 0 });
    await s.reg.stop(s.a);
    await s.until(() => (one(s.reg, m.id).line ? undefined : true), "the new chat started");
    expect(one(s.reg, m.id).status).toBe("working");
  });
});
