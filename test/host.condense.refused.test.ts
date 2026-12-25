import { afterEach, describe, expect, test } from "bun:test";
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

  test("a new chat refused on its first prompt is not moved, and the hand-over is not written twice", async () => {
    const takeover = "[claude-manager] You are taking over. QUOTA";
    const s = await chat({ conns: one(), compact: "fail", takeover });
    await s.say("BIG");
    s.quota("tok-aa");
    await send(s, MSG);
    const next = await s.until(() => s.rec().continuedIn, "the new chat");
    const rec = () => s.reg.list().find((m) => m.id === next)!;
    await s.until(() => (rec().pid === null && rec().resumeAt ? true : undefined), "the parked new chat");
    s.quota("tok-aa", false);
    await s.until(() => (s.fire(), !s.reg.keepsRefused(next) && rec().lastTurnOk && s.reg.quietChild(next) ? true : undefined), "a good turn there");
    expect(s.reg.list()).toHaveLength(2);
    expect(count(s, takeover)).toBe(1);
    expect(count(s, ANSWER_ABOVE)).toBe(1);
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
