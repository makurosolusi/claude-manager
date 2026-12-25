import { afterEach, describe, expect, test } from "bun:test";
import { useConnection } from "../src/host/connection.wiring.ts";
import { tokenEntry } from "./connection.port.fixture.ts";
import { chat as chatIn, dbs, restart as restartIn, verbs, type Chat, type Opts } from "./host.condense.fixture.ts";
import { projectIn, regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// A connection that refuses one chat's size is left by that chat alone: the others and the current pick stay.

const { test: unix } = posixOnly("a chat child that outlives its host");
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home"> = {}) => chatIn({ home: home.home, ...o });

const two = () => [tokenEntry("a", "tok-aa"), tokenEntry("b", "tok-bb", { baseUrl: "http://other.invalid" })];
const MSG = "QUOTA please";
const count = (s: Chat, text: string) => s.lines().filter((l) => l === text).length;
const send = (s: Chat, text: string) => s.reg.send(s.id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
const delivered = (s: Chat) => s.until(() => (s.fire(), s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "a good turn");
const onConn = (s: Chat, id: string) => s.until(() => (s.rec().conn?.id === id && s.rec().pid !== null && s.reg.quietChild(s.id) ? true : undefined), `the chat on ${id}`);

/** A chat whose message `a` refused and that went on with `b`, `a` being the current pick. */
async function moved(): Promise<Chat> {
  const s = await chat({ conns: two() });
  s.port.current = "a";
  await s.say("hi");
  s.quota("tok-aa");
  await send(s, MSG);
  await delivered(s);
  expect(s.rec().conn?.id).toBe("b");
  return s;
}

describe("a refused size moves that chat alone", () => {
  test("the other chat keeps its connection, the current pick stays and nothing is announced", async () => {
    const s = await chat({ conns: two() });
    s.port.current = "a";
    const other = verbs(s, (await s.reg.start({ cwd: projectIn(home.home), separate: true })).id);
    await other.say("there");
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await delivered(s);
    expect([s.rec().conn?.id, other.rec().conn?.id, s.port.current]).toEqual(["b", "a", "a"]);
    expect(s.notices).toEqual([]);
    expect(count(s, MSG)).toBe(2);
    expect(s.rec().sizeRefused).toEqual([{ entry: "a", fp: "fp-aa", at: expect.any(String) }]);
    await other.say("still here");
    expect(other.rec().conn?.id).toBe("a");
    expect(other.rec().sizeRefused).toBeUndefined();
  }, 20_000);

  test("it stays there through later turns", async () => {
    const s = await moved();
    await s.say("more");
    await s.say("and more");
    expect([s.rec().conn?.id, s.reg.connStale(s.rec()), s.port.current]).toEqual(["b", false, "a"]);
  }, 20_000);

  unix("and through a host restart", async () => {
    const old = await moved();
    const s = await restartIn(old, { home: home.home, conns: old.port.entries });
    s.port.current = "a";
    await s.say("after the restart");
    expect([s.rec().conn?.id, s.reg.connStale(s.rec()), s.rec().sizeRefused?.length]).toEqual(["b", false, 1]);
  }, 20_000);

  test("a condensed memory ends it: the chat returns to the current pick", async () => {
    const s = await moved();
    await s.say("BIG");
    await send(s, "LONG one");
    await delivered(s);
    await onConn(s, "a");
    expect(s.compacts()).toBe(1);
    expect(s.rec().sizeRefused).toBeUndefined();
  }, 20_000);

  test("the owner's pick of the entry ends it", async () => {
    const s = await moved();
    s.quota("tok-aa", false);
    await useConnection(s.port, s.reg, "a", { notify: () => undefined, log: () => undefined, announce: () => undefined });
    await onConn(s, "a");
    expect(s.rec().sizeRefused).toBeUndefined();
  }, 20_000);

  test("it ends after a day, and with a new token", async () => {
    const s = await moved();
    s.port.replaceToken("a", "tok-new");
    expect(s.reg.connStale(s.rec())).toBe(true);
    s.port.replaceToken("a", "tok-aa");
    expect(s.reg.connStale(s.rec())).toBe(false);
    s.clock.t += 24 * 60 * 60_000;
    expect(s.reg.connStale(s.rec())).toBe(true);
  }, 20_000);

  test("its own 429 on the other connection does not change the current pick", async () => {
    const conns = [...two(), tokenEntry("c", "tok-cc", { baseUrl: "http://third.invalid" })];
    const s = await chat({ conns });
    s.port.current = "a";
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await delivered(s);
    s.port.mark(conns[1]!, { kind: "rate_limit", resetsAt: new Date(s.clock.t + 3_600_000).toISOString() }, new Date(s.clock.t));
    s.failover.onEvent({ type: "ev", managerId: s.id, ev: { type: "retry", attempt: 2, max: 10, delayMs: 90_000, error: "rate_limit", status: 429 } });
    await s.until(() => (s.fire(), s.rec().conn?.id === "c" && s.reg.quietChild(s.id) ? true : undefined), "the third connection");
    expect(s.port.current).toBe("a");
  }, 20_000);

  test("two connections that both refuse: bounded, the message is kept and the current pick stays", async () => {
    const s = await chat({ conns: two() });
    s.port.current = "a";
    await s.say("hi");
    s.quota("tok-aa");
    s.quota("tok-bb");
    await send(s, MSG);
    await s.until(() => (s.fire(), s.log.some((l) => l.includes("is kept and goes with the next one")) ? true : undefined), "the end");
    const sent = count(s, MSG);
    expect(sent).toBeLessThanOrEqual(4);
    for (let i = 0; i < 5; i++) (s.fire(), await s.later(1));
    expect([count(s, MSG), s.reg.keepsRefused(s.id), s.port.current, s.notices]).toEqual([sent, true, "a", []]);
  }, 25_000);
});
