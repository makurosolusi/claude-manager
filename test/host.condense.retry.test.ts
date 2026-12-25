import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tokenEntry } from "./connection.port.fixture.ts";
import { chat as chatIn, dbs, ENDLESS_BIG, ENDLESS_WINDOW, type Chat, type Opts } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// What becomes of a refused message while the chat still works, when the condensing itself is refused, and when he goes on elsewhere.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home"> = {}) => chatIn({ home: home.home, ...o });

const one = () => [tokenEntry("a", "tok-aa")];
const two = () => [tokenEntry("a", "tok-aa"), tokenEntry("b", "tok-bb", { baseUrl: "http://other.invalid" })];
const MSG = "QUOTA please";
const count = (s: Chat, text: string) => s.lines().filter((l) => l === text).length;
const send = (s: Chat, text: string) => s.reg.send(s.id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
const busy = (s: Chat) => s.reg.workNow(s.id).shells.length + s.reg.workerList(s.id).filter((w) => w.status === "running").length;
const delivered = (s: Chat) => s.until(() => (s.fire(), !s.reg.keepsRefused(s.id) && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "the message delivered");
const parked = (s: Chat) => s.until(() => (s.rec().pid === null && s.rec().resumeAt ? true : undefined), "the parked chat");
/** Lets a switch that should not happen show itself: its timers are run a few times. */
const settle = async (s: Chat) => {
  for (let i = 0; i < 10; i++) await Bun.sleep(20), s.fire();
};

describe("a refused message and work that still runs", () => {
  for (const [name, before, text, compact] of [
    ["condensing fails, a helper runs", "BIG HELPER", "LONG one", "fail"],
    ["a refusal not about size, a helper runs", "hi HELPER", MSG, "ok"],
  ] as const) {
    test(`${name}: nothing is stopped, the message waits and goes when the work ends`, async () => {
      const s = await chat({ conns: two(), compact });
      const first = crypto.randomUUID();
      await s.reg.send(s.id, before, first, "owner");
      await s.turnEnd(first);
      const pid = s.rec().pid;
      s.quota("tok-aa");
      await send(s, text);
      await s.until(() => (s.rec().lastError?.message.includes("goes when") || s.rec().pid !== pid ? true : undefined), "the next step");
      await settle(s);
      await s.later(21);
      await s.later(21);
      await settle(s);
      expect([s.rec().pid, busy(s), s.rec().conn?.id]).toEqual([pid, 1, "a"]);
      expect(s.reg.repairOf(s.id)?.failed ?? 0).toBe(0);
      writeFileSync(`${s.file}.done`, "");
      await s.until(() => (busy(s) === 0 ? true : undefined), "the end of the work");
      await s.tick();
      await s.until(() => (s.fire(), s.rec().conn?.id === "b" ? true : undefined), "the switch");
      if (text === MSG) await delivered(s);
      expect(s.rec().continuedIn).toBeUndefined();
    }, 20_000);
  }
});

describe("a refused message and a background shell that never ends", () => {
  /** A chat left with `before` running whose next message connection `a` refuses, after its first look. */
  const refusedBeside = async (before: string) => {
    const s = await chat({ conns: two() });
    const first = crypto.randomUUID();
    await s.reg.send(s.id, before, first, "owner");
    await s.turnEnd(first);
    const pid = s.rec().pid;
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.rec().lastError?.message.includes("Your message is kept") || s.rec().pid !== pid ? true : undefined), "the wait");
    return { s, pid };
  };
  /** Nothing is stopped or switched after `min` more minutes. */
  const unchanged = async (s: Chat, pid: number | null, min: number) => {
    await s.later(min);
    await settle(s);
    expect([s.rec().pid, s.rec().conn?.id, s.reg.workNow(s.id).shells.length]).toEqual([pid, "a", 1]);
  };
  const switched = async (s: Chat, min: number) => {
    await s.later(min);
    await delivered(s);
    await s.later(21);
    await settle(s);
    expect([s.rec().conn?.id, count(s, MSG), s.reg.list().length]).toEqual(["b", 2, 1]);
    expect(s.lines().some((l) => l.includes("sleep 9"))).toBe(true);
  };

  test("it is stopped after 20 minutes, the message goes once, and the chat is told which", async () => {
    const { s, pid } = await refusedBeside("hi SHELL");
    expect(s.rec().lastError?.message).toContain("within 20 minutes");
    await unchanged(s, pid, 10);
    await unchanged(s, pid, 9);
    await switched(s, 2);
  }, 20_000);

  test("beside a helper the helper is waited for, and the 20 minutes begin when it ended", async () => {
    const { s, pid } = await refusedBeside("hi HELPER SHELL");
    await unchanged(s, pid, 25);
    await unchanged(s, pid, 25);
    expect(s.rec().lastError?.message).toContain("helpers are done");
    writeFileSync(`${s.file}.done`, "");
    await s.until(() => (s.reg.workerList(s.id).every((w) => w.status !== "running") ? true : undefined), "the end of the helper");
    await unchanged(s, pid, 1);
    await unchanged(s, pid, 18);
    await switched(s, 3);
  }, 20_000);
});

describe("the condensing itself is refused", () => {
  test("by a used-up quota: the chat switches, the kept message goes once and it stays there", async () => {
    const s = await chat({ conns: two() });
    await s.say("BIG");
    s.quota("tok-aa");
    writeFileSync(`${s.file}.limit-tok-aa`, "");
    await send(s, MSG);
    await delivered(s);
    await settle(s);
    await s.later(21);
    await settle(s);
    expect(s.log.some((l) => l.includes("condensing failed"))).toBe(true);
    expect(s.lines()).toEqual(["BIG", MSG, "/compact", MSG]);
    expect([s.rec().conn?.id, s.rec().continuedIn, s.reg.list().length]).toEqual(["b", undefined, 1]);
  }, 20_000);
});

describe("what it says about a refused message", () => {
  test("it never promises to send again when no try is left", async () => {
    const s = await chat({ window: ENDLESS_WINDOW });
    await s.say("hi");
    await send(s, ENDLESS_BIG);
    const gaveUp = () => s.log.some((l) => l.includes("is kept and goes with the next one"));
    const broken: number[] = [];
    for (let i = 0; i < 12 && !gaveUp(); i++) {
      await s.until(() => (s.reg.quietChild(s.id) || s.rec().pid === null ? true : undefined), "rest");
      await Bun.sleep(50);
      const failed = s.reg.repairOf(s.id)?.failed ?? 0;
      if (s.rec().lastError?.message.includes("sends it again by itself") && failed >= 3) broken.push(failed);
      await s.later(21);
    }
    expect(broken).toEqual([]);
    expect(s.rec().lastError?.next).toBe("owner");
  }, 20_000);

  test("one chat's refusal does not report every connection as out, nor mark the entry", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await parked(s);
    expect(s.notices.filter((n) => n.includes("all-exhausted"))).toEqual([]);
    expect(s.port.health(s.port.list().entries[0]!, new Date(s.clock.t)).status).not.toBe("exhausted");
  }, 15_000);
});

describe("he goes on in a new chat", () => {
  test("while the refused one waits for a connection", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await parked(s);
    s.quota("tok-aa", false);
    const { id: next } = await s.goOn(s.id);
    await s.until(() => (s.fire(), !s.reg.keepsRefused(next) && s.reg.quietChild(next) ? true : undefined), "the message there");
    await settle(s);
    expect([count(s, MSG), s.rec().pid, s.rec().resumeAt]).toEqual([2, null, undefined]);
  }, 20_000);

  test("right after a switch: the old chat is not started again", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.rec().pid === null && s.rec().exit?.reason === "connection" ? true : undefined), "the stopped chat");
    await Bun.sleep(20);
    const { id: next } = await s.goOn(s.id);
    const rec = () => s.reg.list().find((m) => m.id === next)!;
    await settle(s);
    await s.until(() => (s.fire(), !s.reg.keepsRefused(next) && rec().lastTurnOk && s.reg.quietChild(next) ? true : undefined), "the message there");
    // The new chat does not take the old one's avoided connection over: it is refused there once and moves by itself.
    expect([count(s, MSG), s.rec().pid]).toEqual([3, null]);
  }, 20_000);
});
