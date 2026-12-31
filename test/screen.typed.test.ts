import { expect, spyOn, test } from "bun:test";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { getQuickRow, setQuickRow, withNote } from "../src/web/lib/quick.client.ts";
import { screenMode } from "../src/web/lib/screen.mode.ts";
import { runTyped, turnScreen, warm, type TypedDeps } from "../src/web/lib/screen.typed.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";

// T-2674 D2: a typed message ends in exactly one of: the order did it, or it is sent once as it is.

spyOn(console, "warn").mockImplementation(() => {});

type Answer = QuickOut | Error | "never" | Promise<QuickOut>;
const steps = (over: Partial<QuickOut> = {}): QuickOut => ({ kind: "steps", mac: "Studio", did: ["app Calculator"], ...over });

/** An order over fakes. `answers` are given to go and more in turn; `log` holds what happened, in order. */
function order(chat: string, answers: Answer[], over: Partial<TypedDeps> = {}, sendOk = true) {
  const log: string[] = [];
  const calls: QuickCall[] = [];
  const sent: (string | undefined)[] = [];
  let shown = () => {};
  const deps: TypedDeps = {
    call: (c) => {
      calls.push(c);
      log.push(c.do);
      if (c.do !== "go" && c.do !== "more") return Promise.resolve({ kind: "pass", mac: "" });
      const next = answers.shift() ?? "never";
      if (next === "never") return new Promise(() => {});
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    orderShown: (_m, key) => { log.push(`shown?${key.split(":")[1]}`); return new Promise<boolean>((r) => { shown = () => r(true); }); },
    loadPast: async () => {},
    // The 4 s limit is over at once only when no answer comes; a retry waits not at all.
    wait: (ms) => (ms > 1_000 ? Bun.sleep(5) : Promise.resolve()),
    ...over,
  };
  const run = () => runTyped({
    managerId: chat, text: "buka Kalkulator",
    off: () => { log.push("off"); },
    send: () => { log.push("send"); sent.push(withNote(chat, "buka Kalkulator", undefined)); return Promise.resolve(sendOk); },
  }, deps);
  return { run, log, calls, sent, deps, shown: () => shown() };
}
const settle = () => Bun.sleep(10);
const count = (log: string[], what: string) => log.filter((l) => l === what).length;

test("5: steps take the words; the bubble goes only once the order stands in the chat", async () => {
  const o = order("t5", [steps({ more: true, line: "click \"9\"", mode: { managerId: "t5", app: "Calculator", mac: "Studio" } }), steps({ said: "Sembilan puluh." })]);
  expect(await o.run()).toBe(true);
  expect(o.calls[0]).toMatchObject({ do: "go", typed: true, text: "buka Kalkulator" });
  expect(screenMode("t5")?.app).toBe("Calculator");
  await settle();
  expect(getQuickRow()).toMatchObject({ managerId: "t5", typed: true, said: "Sembilan puluh.", end: { how: "done" } });
  expect(o.log).not.toContain("off");
  o.shown();
  await settle();
  expect(count(o.log, "off")).toBe(1);
  expect(o.log).not.toContain("send");
});

test("6: pass, hold, say and an error: the bubble goes and the same words are sent once", async () => {
  const answers: Answer[] = [{ kind: "pass", mac: "" }, { kind: "hold", mac: "" }, { kind: "say", mac: "", line: "Halo" }, new Error("500")];
  for (const answer of answers) {
    const o = order("t6", [answer]);
    expect(await o.run()).toBe(true);
    expect(o.log.filter((l) => l === "off" || l === "send")).toEqual(["off", "send"]);
    expect(o.sent).toEqual([undefined]);
  }
});

test("6 and 7: no answer in time: leave, one send, and a late answer changes nothing", async () => {
  let late = (_: QuickOut) => {};
  const o = order("t7", [new Promise<QuickOut>((r) => { late = r; })]);
  setQuickRow(null);
  expect(await o.run()).toBe(true);
  expect(o.log).toEqual(["go", "leave", "off", "send"]);
  late(steps({ mode: { managerId: "t7", app: "Calculator", mac: "Studio" } }));
  await settle();
  expect(count(o.log, "send")).toBe(1);
  expect(getQuickRow()).toBeNull();
  expect(screenMode("t7")).toBeNull();
});

test("a leave that gets lost is tried again", async () => {
  const o = order("t7l", ["never"]);
  const served = o.deps.call;
  let lost = 1;
  o.deps.call = (c) => (c.do === "leave" && lost-- > 0 ? (o.log.push("lost"), Promise.reject(new Error("net"))) : served(c));
  expect(await o.run()).toBe(true);
  await settle();
  expect(o.log.filter((l) => l === "lost" || l === "leave")).toEqual(["lost", "leave"]);
  expect(count(o.log, "send")).toBe(1);
});

test("a pass with a note sends the note along, as an On screen line", async () => {
  const o = order("t8p", [{ kind: "pass", mac: "", note: "Not done" }]);
  await o.run();
  expect(o.sent[0]).toMatch(/^On screen \(order [^\s()]+:\d+\): Not done$/);
});

test("8: steps that end with a note: the note goes with one ordinary send, then told", async () => {
  const o = order("t8", [steps({ more: true }), steps({ note: "Stopped at the second step", why: "not-found" })]);
  expect(await o.run()).toBe(true);
  await settle();
  expect(o.log.filter((l) => ["off", "send", "told", "untold"].includes(l))).toEqual(["off", "send", "told"]);
  expect(o.sent[0]).toMatch(/^On screen \(order [^\s()]+:\d+\): Stopped at the second step$/);
  expect(getQuickRow()).toMatchObject({ inTurn: true, typed: true });
});

test("8: a failed send of the note says untold and leaves no note behind", async () => {
  const o = order("t8f", [steps({ note: "n" })], {}, false);
  await o.run();
  await settle();
  expect(count(o.log, "send")).toBe(1);
  expect(o.log).toContain("untold");
  expect(withNote("t8f", "buka Kalkulator", undefined)).toBeUndefined();
});

test("steps that can no longer be followed: nothing is sent, the row says lost", async () => {
  const o = order("tl", [steps({ more: true }), ...Array.from({ length: 5 }, () => new Error("down"))]);
  await o.run();
  await settle();
  expect(count(o.log, "more")).toBe(5);
  expect(getQuickRow()?.end).toEqual({ how: "lost" });
  o.shown();
  await settle();
  expect(o.log).toContain("off");
  expect(o.log).not.toContain("send");
});

/** An order whose steps are followed no further, over a list that answers `held` in turn (then false); the waits are counted. */
async function lost(chat: string, held: (boolean | Error)[]) {
  const waits: number[] = [];
  let asks = 0;
  const o = order(chat, [steps({ more: true }), ...Array.from({ length: 5 }, () => new Error("down"))], {
    orderShown: () => {
      asks++;
      const next = held.shift() ?? false;
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    wait: (ms) => { if (ms === 4_000) return Bun.sleep(5); if (ms === 5_000) waits.push(ms); return Promise.resolve(); },
  });
  await o.run();
  await settle();
  return { log: o.log, asks: () => asks, waits };
}

test("lost and never listed: the bubble stays, asked 24 times more and then no longer", async () => {
  const l = await lost("tn", []);
  expect(l.asks()).toBe(25);
  expect(l.waits).toHaveLength(24);
  expect(l.log).not.toContain("off");
  expect(l.log).not.toContain("send");
});

test("lost and listed at the third ask, a failed one counting as no: the bubble goes once", async () => {
  const l = await lost("t3", [false, new Error("down"), true]);
  expect(l.asks()).toBe(3);
  expect(count(l.log, "off")).toBe(1);
});

test("stop: the row says stopped, and runs again when the stop did not arrive", async () => {
  let more = (_: QuickOut) => {};
  const o = order("ts", [steps({ more: true }), new Promise<QuickOut>((r) => { more = r; })]);
  await o.run();
  getQuickRow()!.stop();
  expect(getQuickRow()?.end).toEqual({ how: "stopped" });
  expect(o.log).toContain("stop");
  more(steps());
  await settle();
  expect(getQuickRow()?.end).toEqual({ how: "stopped" });

  const failing = order("ts2", [steps({ more: true })]);
  const call = failing.deps.call;
  failing.deps.call = (c) => (c.do === "stop" ? Promise.reject(new Error("down")) : call(c));
  await failing.run();
  getQuickRow()!.stop();
  await settle();
  expect(getQuickRow()?.end).toBeNull();
});

test("the mode by hand, and getting ready once a minute", async () => {
  const o = order("tm", [], { call: (c) => { o.calls.push(c); return Promise.resolve({ kind: "pass", mac: "Studio", mode: c.do === "on" ? { managerId: "tm", app: null, mac: "Studio" } : null }); } });
  expect((await turnScreen("tm", true, o.deps)).mode).toEqual({ managerId: "tm", app: null, mac: "Studio" });
  expect(screenMode("tm")?.mac).toBe("Studio");
  await turnScreen("tm", false, o.deps);
  expect(screenMode("tm")).toBeNull();
  o.calls.length = 0;
  for (const now of [1_000, 30_000, 62_000]) warm("tm", o.deps, now);
  expect(o.calls.map((c) => [c.do, c.typed])).toEqual([["start", true], ["start", true]]);
  expect((await turnScreen("tm", true, { ...o.deps, call: () => Promise.reject(new Error("down")) })).mode).toBeUndefined();
});

// Last: the refusal holds for the rest of the page's life.
test("9: refused as local-only: the ordinary send, and nothing is asked any more", async () => {
  const refusal = new ManagersApiError("POST", "/api/quick", 403, "no", false, false, "local-only");
  const o = order("t9", [refusal]);
  expect(await o.run()).toBe(true);
  expect(o.log).toEqual(["go", "off", "send"]);
  o.log.length = 0;
  expect(await o.run()).toBe(true);
  warm("t9", o.deps);
  expect(o.log).toEqual(["off", "send"]);
});
