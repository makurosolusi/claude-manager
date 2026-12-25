import { afterEach, describe, expect, test } from "bun:test";
import { appendHistory } from "../src/claude/connections.history.ts";
import { useConnection, wireConnections } from "../src/host/connection.wiring.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { scene } from "./connection.scene.fixture.ts";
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
const onConn = (s: Chat, id: string) => s.until(() => (s.fire(), s.rec().conn?.id === id &&s.rec().pid !== null && s.reg.quietChild(s.id) ? true : undefined), `the chat on ${id}`);

/** A chat whose message `a` refused and that went on with `b`, `a` being the current pick. */
async function moved(conns = two()): Promise<Chat> {
  const s = await chat({ conns });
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

  const wired = (s: Chat) => wireConnections(s.reg, { port: s.port, notify: () => undefined, log: () => undefined, reminded: { read: () => ({}), write: () => undefined }, env: {}, probe: async () => ({ ok: true }) as never });

  test("the owner's Test of the entry ends it", async () => {
    const s = await moved();
    const w = wired(s);
    await w.handlers["connections.checked"]({ id: "a", ok: true, errorClass: null });
    expect([s.rec().sizeRefused, s.rec().ownPick]).toEqual([undefined, undefined]);
    w.dispose();
  }, 20_000);

  test("a pick made while the host was down ends it at the next start, an older one does not", async () => {
    const s = await moved();
    const picked = (at: number) => appendHistory({ at: new Date(at).toISOString(), host: "h", from: null, to: { id: "a", name: "A" } as never, cause: "owner", managers: [], workers: 0, kind: "owner-pick" });
    picked(s.clock.t - 60_000);
    wired(s).dispose();
    expect(s.rec().sizeRefused?.length).toBe(1);
    picked(s.clock.t + 60_000);
    wired(s).dispose();
    expect([s.rec().sizeRefused, s.rec().ownPick]).toEqual([undefined, undefined]);
  }, 20_000);

  const three = () => [...two(), tokenEntry("c", "tok-cc", { baseUrl: "http://third.invalid" })];
  const kept = (s: Chat) => [s.rec().sizeRefused?.map((r) => r.entry), s.rec().ownPick?.entry];

  test("the owner's pick of a third one takes the chat there, still off the refusing one", async () => {
    const s = await moved(three());
    await useConnection(s.port, s.reg, "c", { notify: () => undefined, log: () => undefined, announce: () => undefined });
    await onConn(s, "c");
    expect(kept(s)).toEqual([["a"], undefined]);
  }, 20_000);

  test("such a pick made while the host was down does the same, if it is newer than the chat's own", async () => {
    const s = await moved(three());
    const picked = (at: number) => appendHistory({ at: new Date(at).toISOString(), host: "h", from: null, to: { id: "c", name: "C" } as never, cause: "owner", managers: [], workers: 0, kind: "owner-pick" });
    picked(s.clock.t - 60_000);
    wired(s).dispose();
    expect(kept(s)).toEqual([["a"], "b"]);
    picked(s.clock.t + 60_000);
    wired(s).dispose();
    expect(kept(s)).toEqual([["a"], undefined]);
  }, 20_000);

  test("a Test of a third one leaves the chat where it is", async () => {
    const s = await moved(three());
    const w = wired(s);
    await w.handlers["connections.checked"]({ id: "c", ok: true, errorClass: null });
    expect(kept(s)).toEqual([["a"], "b"]);
    w.dispose();
  }, 20_000);

  test("its own connection used up: the owner's message wakes it on a healthy one", async () => {
    const s = await moved(three());
    await s.reg.stop(s.id, "reaped");
    s.port.mark(s.port.entries[1]!, { kind: "rate_limit", resetsAt: new Date(s.clock.t + 3_600_000).toISOString() }, new Date(s.clock.t));
    await send(s, "wake");
    await delivered(s);
    expect(s.rec().conn?.id).toBe("c");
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

  /** Order B, A, C with A current: A refused the chat's size, so it runs on B. */
  async function movedToFirst(): Promise<Chat> {
    const s = await chat({ conns: [...two().reverse(), tokenEntry("c", "tok-cc", { baseUrl: "http://third.invalid" })] });
    s.port.current = "a";
    await s.say("hi");
    s.quota("tok-aa");
    await send(s, MSG);
    await delivered(s);
    expect(s.rec().conn?.id).toBe("b");
    return s;
  }
  const lineNames = (s: Chat) => s.rec().lastError?.message ?? "";

  for (const [what, fail] of [
    ["a network error", { class: "network", text: "API Error: Connection error." }],
    ["a first 5xx", { class: "server", text: "API Error: 529 overloaded_error" }],
  ] as const) {
    test(`then ${what} on the next one: the chat runs on the third and its line says so`, async () => {
      const s = await movedToFirst();
      (s.failover as unknown as { onTransient(id: string, cls: string, resendable: boolean): void }).onTransient(s.id, fail.class, false);
      expect(s.rec().lastError?.message).toContain("koneksi C");
      await onConn(s, "c");
      expect([s.rec().conn?.id, s.port.current]).toEqual(["c", "a"]);
    }, 20_000);
  }

  test("the next one has no access to the chat's model: the third one, without going back and forth", async () => {
    const s = await chat({ conns: [...two().reverse(), tokenEntry("c", "tok-cc", { baseUrl: "http://third.invalid" })], probeOk: true });
    await s.say("hi");
    // B answers this chat 403 although its check goes through: blocked there, on to A.
    s.deny("tok-bb");
    await s.reg.send(s.id, "more", crypto.randomUUID(), "owner");
    await onConn(s, "a");
    s.quota("tok-aa");
    await send(s, MSG);
    await delivered(s);
    await s.say("more");
    expect([s.rec().conn?.id, s.reg.connStale(s.rec()), s.port.current]).toEqual(["c", false, "a"]);
  }, 25_000);

  test("only two, and the other one fails: back to the refusing one, no wait and no all-out alert", async () => {
    const s = await moved();
    s.quota("tok-aa", false);
    (s.failover as unknown as { onTransient(id: string, cls: string, resendable: boolean): void }).onTransient(s.id, "network", false);
    expect(lineNames(s)).toContain("koneksi A");
    await onConn(s, "a");
    expect([s.failover.waiting, s.notices.filter((n) => n !== "switch"), s.port.current]).toEqual([0, [], "a"]);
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

describe("a timed release of parked chats", () => {
  /** m0 stays off a refusing connection, m1 does not; both released on `b` by the timer. */
  function release(ids: string[]) {
    const port = memPort(two());
    port.current = "a";
    const noted: (string | undefined)[][] = [];
    const sc = scene(port, 2, { chats: { noteSizeRefusal: () => undefined, detoured: (id) => id === "m0", pickFor: () => undefined, notePick: (id, e) => void noted.push([id, e?.id]) } });
    const jobs = ids.map((id) => ({ id, from: "A", why: "rate-limited" }));
    (sc.f as unknown as { resumeParked(j: unknown, e: unknown, owner: boolean, heal: boolean): void }).resumeParked(jobs, port.entries[1], false, false);
    return { current: port.current, announced: sc.announced.map((e) => e.managers), noted };
  }

  test("of only a chat on its own way announces nothing and keeps the current pick", () => {
    expect(release(["m0"])).toEqual({ current: "a", announced: [], noted: [["m0", "b"]] });
  });

  test("with both kinds, the other one moves the current pick and the switch is told", () => {
    expect(release(["m0", "m1"])).toEqual({ current: "b", announced: [["m0", "m1"]], noted: [["m0", "b"]] });
  });
});
