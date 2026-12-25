import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { ANSWER_ABOVE } from "../src/host/host.condense.turns.ts";
import { tokenEntry } from "./connection.port.fixture.ts";
import { chat as chatIn, dbs, restart as restartIn, type Chat, type Opts } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// A connection that wrongly says "too long" is a connection problem: the chat switches or waits, and the message arrives once.

const { test: unix } = posixOnly("a chat child that outlives its host");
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
/** The failover's timers come due until the chat had a good turn. */
const delivered = (s: Chat) => s.until(() => (s.fire(), s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "a good turn");
const nothingElse = (s: Chat) => {
  expect(s.compacts()).toBe(0);
  expect(s.rec().continuedIn).toBeUndefined();
  expect(s.reg.list()).toHaveLength(1);
  expect(s.reg.keepsRefused(s.id)).toBe(false);
};

describe("a refusal that cannot be about size", () => {
  test("a small chat switches connection and its message arrives exactly once", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await delivered(s);
    nothingElse(s);
    expect(s.lines()).toEqual(["hi", MSG, MSG]);
    expect(s.rec().conn?.id).toBe("b");
  }, 15_000);

  test("with no other connection it says so, waits, then sends once", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.rec().pid === null && s.rec().resumeAt ? true : undefined), "the parked chat");
    expect(s.rec().lastError?.message).toBe("Claude connection A refused the request; the app waits and sends it again by itself");
    expect(count(s, MSG)).toBe(1);
    s.quota("tok-aa", false);
    await delivered(s);
    nothingElse(s);
    expect(count(s, MSG)).toBe(2);
  }, 15_000);

  test("a connection that keeps refusing ends after three tries, with the message kept", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.fire(), s.log.some((l) => l.includes("is kept and goes with the next one")) ? true : undefined), "the end");
    expect(count(s, MSG)).toBeLessThanOrEqual(4);
    expect(s.compacts()).toBe(1); // the last try before giving up
    expect([s.rec().continuedIn, s.reg.list().length]).toEqual([undefined, 1]);
    expect(s.reg.keepsRefused(s.id)).toBe(true);
  }, 15_000);

  test("a chat that looks small but fits only after /compact is condensed before giving up, and gets its message once", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    await send(s, "HIDDEN please");
    await delivered(s);
    expect(s.lines()).toEqual(["hi", "HIDDEN please", "HIDDEN please", "HIDDEN please", "/compact", "HIDDEN please"]);
    expect([s.rec().continuedIn, s.reg.list().length, s.reg.keepsRefused(s.id)]).toEqual([undefined, 1, false]);
  }, 15_000);

  test("right after a successful condensing it does not condense again", async () => {
    const s = await chat({ conns: one() });
    await s.say("BIG");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.rec().pid === null && s.rec().resumeAt ? true : undefined), "the parked chat");
    expect(s.compacts()).toBe(1);
    expect(s.rec().continuedIn).toBeUndefined();
    s.quota("tok-aa", false);
    await delivered(s);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test("a new chat he starts, refused on its first prompt, does not move on, and the hand-over is not written twice", async () => {
    const takeover = "[claude-manager] You are taking over. QUOTA";
    const s = await chat({ conns: one(), compact: "fail", takeover });
    await s.say("BIG");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.fire(), s.log.some((l) => l.includes("is kept and goes with the next one")) ? true : undefined), "the end");
    await s.until(() => (s.reg.quietChild(s.id) || s.rec().pid === null ? true : undefined), "rest");
    const { id: next } = await s.goOn(s.id);
    const rec = () => s.reg.list().find((m) => m.id === next)!;
    await s.until(() => (rec().pid === null && rec().resumeAt ? true : undefined), "the parked new chat");
    s.quota("tok-aa", false);
    await s.until(() => (s.fire(), !s.reg.keepsRefused(next) && rec().lastTurnOk && s.reg.quietChild(next) ? true : undefined), "a good turn there");
    expect(s.reg.list()).toHaveLength(2);
    expect(count(s, takeover)).toBe(1);
    expect(count(s, ANSWER_ABOVE)).toBe(1);
    await s.until(() => (s.rec().pid === null ? true : undefined), "the old chat asleep");
    expect(s.rec().exit?.reason).toBe("reaped");
  }, 15_000);

  test("a short message refused every time ends with it kept and shown as not sent, and his next one takes it along", async () => {
    const s = await chat({ conns: one() });
    await s.say("BIG");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.fire(), s.log.some((l) => l.includes("is kept and goes with the next one")) ? true : undefined), "the end");
    expect(s.compacts()).toBe(1);
    expect([s.rec().continuedIn, s.reg.list().length]).toEqual([undefined, 1]);
    expect(s.rec()).toMatchObject({ unread: { his: 1, said: MSG }, lastError: { next: "owner" } });
    const before = count(s, MSG);
    s.quota("tok-aa", false);
    await send(s, "next one");
    await s.until(() => (s.fire(), count(s, "next one") && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "his next message");
    expect([count(s, MSG), count(s, "next one"), s.reg.keepsRefused(s.id)]).toEqual([before + 1, 1, false]);
    expect(s.lines().slice(-2)).toEqual([MSG, "next one"]);
  }, 20_000);

  test("a chat that is small, but not for its connection's learned window, is condensed", async () => {
    const s = await chat({ conns: one(), window: 1_000 });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
  }, 15_000);

  test("a really big chat still condenses and sends again", async () => {
    const s = await chat({ conns: two() });
    await s.say("BIG");
    await send(s, "LONG one");
    await delivered(s);
    expect(s.lines()).toEqual(["BIG", "LONG one", "/compact", "LONG one"]);
    expect(s.rec().conn?.id).toBe("a");
  }, 15_000);

  const parked = (s: Chat) => s.until(() => (s.rec().pid === null && s.rec().resumeAt ? true : undefined), "the parked chat");
  const gaveUp = (s: Chat) => s.until(() => (s.fire(), s.log.some((l) => l.includes("is kept and goes with the next one")) ? true : undefined), "the end");

  test("a new chat's first message, refused falsely, is not condensed", async () => {
    const s = await chat({ conns: one() });
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.compacts() || s.rec().resumeAt ? true : undefined), "the next step");
    expect(s.compacts()).toBe(0);
    await parked(s);
    s.quota("tok-aa", false);
    await delivered(s);
    nothingElse(s);
    expect(count(s, MSG)).toBe(2);
  }, 15_000);

  test("the first message after the child was started again, refused falsely, is not condensed", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    await s.reg.stop(s.id, "reaped");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.compacts() || s.rec().resumeAt ? true : undefined), "the next step");
    expect(s.compacts()).toBe(0);
  }, 15_000);

  test("he writes again while it waits and is refused again: still nothing is condensed", async () => {
    const s = await chat({ conns: one() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await parked(s);
    await send(s, "QUOTA again");
    await s.until(() => (s.compacts() || (s.rec().pid === null && count(s, "QUOTA again")) ? true : undefined), "the next step");
    expect(s.compacts()).toBe(0);
    s.quota("tok-aa", false);
    await delivered(s);
    nothingElse(s);
  }, 15_000);

  test("with a refused message given up, another turn that gets a 429 is the one sent again", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    s.quota("tok-bb");
    await send(s, MSG);
    await gaveUp(s);
    await s.until(() => (s.fire(), s.reg.quietChild(s.id) || s.rec().pid === null ? true : undefined), "rest");
    const before = count(s, MSG);
    const token = s.rec().conn!.id === "a" ? "tok-aa" : "tok-bb";
    writeFileSync(`${s.file}.limit-${token}`, "");
    await s.reg.send(s.id, "LIMIT report", crypto.randomUUID(), "app");
    // The kept one goes ahead of the report and is refused there: the chat leaves that connection at once, the report with it.
    await s.until(() => (s.fire(), count(s, "LIMIT report") === 2 && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "the report on the next connection");
    // It goes ahead as with any next turn; it never takes the report's place.
    expect([count(s, "LIMIT report"), count(s, MSG), s.reg.keepsRefused(s.id)]).toEqual([2, before + 2, true]);
    expect(s.rec().conn?.id).not.toBe(token.slice(-2, -1));
  }, 20_000);

  // Above, the kept message is refused before any 429 and takes the chat away. Taken this time, the report alone is resent.
  test("in a chat on no way of its own, a 429 after a kept message resends only the report, then moves", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    s.quota("tok-bb");
    await send(s, MSG);
    await gaveUp(s);
    await s.until(() => (s.fire(), s.reg.quietChild(s.id) || s.rec().pid === null ? true : undefined), "rest");
    for (const id of ["a", "b"]) s.reg.forgetSizeRefusals(id);
    const before = count(s, MSG);
    const token = s.rec().conn!.id === "a" ? "tok-aa" : "tok-bb";
    s.quota("tok-aa", false);
    s.quota("tok-bb", false);
    writeFileSync(`${s.file}.limit-${token}`, "");
    await s.reg.send(s.id, "LIMIT report", crypto.randomUUID(), "app");
    await s.until(() => (s.fire(), s.rec().conn?.id !== token.slice(-2, -1) && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "the report on the next connection");
    expect([count(s, "LIMIT report"), count(s, MSG), s.reg.keepsRefused(s.id)]).toEqual([5, before + 1, false]);
  }, 20_000);

  test("a helper stopped by a 429 switch is named to the chat", async () => {
    const s = await chat({ conns: two() });
    await send(s, "HELPER");
    await s.until(() => (s.rec().lastTurnOk ? true : undefined), "the turn that left a helper");
    writeFileSync(`${s.file}.limit-tok-aa`, "");
    await s.reg.send(s.id, "LIMIT report", crypto.randomUUID(), "app");
    await s.until(() => (s.fire(), s.rec().conn?.id === "b" && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "the next connection");
    expect(s.lines().join("\n")).toContain("- coder:");
  }, 20_000);

  test("an app turn that was never read is not shortened to the line about one above", async () => {
    const s = await chat({});
    const turn = (text: string) => ({ uuid: crypto.randomUUID(), of: [], text, app: true });
    s.reg.noteRepair(s.id, { turns: [{ ...turn("refused report"), refused: true }, turn("unread report")] });
    s.reg.shortenRefused(s.id);
    expect(s.reg.repairOf(s.id)!.turns.map((t) => t.text)).toEqual([ANSWER_ABOVE, "unread report"]);
  });

  test("two connections that both refuse: it ends, with the message kept and no new chat", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    s.quota("tok-bb");
    await send(s, MSG);
    await gaveUp(s);
    expect(count(s, MSG)).toBeLessThanOrEqual(4);
    expect(s.compacts()).toBeLessThanOrEqual(1);
    expect([s.rec().continuedIn, s.reg.list().length, s.reg.keepsRefused(s.id)]).toEqual([undefined, 1, true]);
  }, 20_000);

  test("Stop during a refusal switch: nothing goes on, the message is kept", async () => {
    const s = await chat({ conns: two() });
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await s.until(() => (s.rec().pid === null ? true : undefined), "the switch");
    await s.reg.stop(s.id);
    s.fire();
    await Bun.sleep(100);
    expect([count(s, MSG), s.rec().pid, s.reg.keepsRefused(s.id)]).toEqual([1, null, true]);
  }, 15_000);

  test("Stop during the last condensing: nothing goes on, the message is kept", async () => {
    const s = await chat({ conns: one(), compact: "hold" });
    await s.say("hi");
    await send(s, "HIDDEN please");
    await s.until(() => (s.fire(), s.compacts() ? true : undefined), "the condensing");
    await s.reg.stop(s.id);
    s.open();
    s.fire();
    await Bun.sleep(100);
    expect([count(s, "HIDDEN please"), s.rec().pid, s.reg.keepsRefused(s.id)]).toEqual([3, null, true]);
  }, 15_000);

  unix("a restart during the last condensing: the message goes once, after at most one /compact", async () => {
    const conns = one();
    const old = await chat({ conns, compact: "hold" });
    await old.say("hi");
    await send(old, "HIDDEN please");
    await old.until(() => (old.fire(), old.compacts() ? true : undefined), "the condensing");
    const s = await restartIn(old, { home: home.home, conns, compact: "hold" });
    s.open();
    await delivered(s);
    expect([s.compacts(), count(s, "HIDDEN please"), s.reg.keepsRefused(s.id), s.reg.list().length]).toEqual([1, 4, false, 1]);
  }, 20_000);

  test("the last condensing fails: it gives up, with the message kept and no new chat", async () => {
    const s = await chat({ conns: one(), compact: "fail" });
    await s.say("hi");
    await send(s, "HIDDEN please");
    await gaveUp(s);
    expect([s.compacts(), count(s, "HIDDEN please"), s.rec().continuedIn, s.reg.list().length, s.reg.keepsRefused(s.id)]).toEqual([1, 3, undefined, 1, true]);
  }, 15_000);

  unix("a restart while it waits loses and doubles nothing", async () => {
    const conns = one();
    const old = await chat({ conns });
    await old.say("hi");
    old.quota("tok-aa");
    await send(old, MSG);
    await old.until(() => (old.rec().pid === null && old.rec().resumeAt ? true : undefined), "the parked chat");
    old.quota("tok-aa", false);
    const s = await restartIn(old, { home: home.home, conns });
    await delivered(s);
    nothingElse(s);
    expect(count(s, MSG)).toBe(2);
  }, 20_000);
});
