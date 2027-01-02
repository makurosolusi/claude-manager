import { afterEach, describe, expect, test } from "bun:test";
import type { Ws } from "../src/server/managers.hub.ts";
import { createEarsPage } from "../src/server/voice.ears.page.ts";
import { createVoiceRelay } from "../src/server/voice.relay.ts";

// The computer that watches this screen as a page of the real voice relay. The host behind it is played by the test: `calls` is what it
// was asked, `up`, `started`, `ended` and `no` are its events.

type Sent = { type: string; id?: string; elsewhere?: true; end?: true; on?: boolean; state?: string; name?: string; managerId?: string; ms?: number };
const M = "mgr-1";
const clip = (id: string, turn = "t1", seq = 0) => ({ type: "voice" as const, id, text: `text ${id}`, at: 1, managerId: M, turn, seq });
const end = (turn = "t1", seq = 9) => ({ ...clip(`${turn}-end`, turn, seq), text: "", end: true as const });
const STOP = { type: "voice" as const, id: "stop-1", text: "", at: 1, end: true as const, stop: true as const };
const tick = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

const cleanups: (() => void)[] = [];
afterEach(() => { for (const f of cleanups.splice(0)) f(); });

async function world(o: { down?: boolean } = {}) {
  let t = 1_000_000, watched = true, turned = () => {};
  let jobs: { at: number; fn: () => void }[] = [];
  const later = (fn: () => void, ms: number) => { const j = { at: t + ms, fn }; jobs.push(j); return () => { jobs = jobs.filter((x) => x !== j); }; };
  const calls: string[] = [];
  const ears = createEarsPage({ relay: () => r, now: () => t, later, call: async (a) => { calls.push(Object.entries(a).map(([k, v]) => (v === true ? k : `${k} ${v}`)).join()); if (o.down) throw new Error("host down"); } });
  const r: ReturnType<typeof createVoiceRelay> = createVoiceRelay({
    ears, now: () => t, later, viewed: { check: (f: () => void) => { turned = f; }, on: () => watched },
    send: (ws, f) => (ears.is(ws) ? ears.hear(f) : (ws as unknown as { sent: Sent[] }).sent.push(f as Sent)),
  });
  cleanups.push(() => { ears.stop(); r.stop(); });
  const pass = async (ms: number) => {
    for (const until = t + ms; ; ) {
      await tick();
      const j = jobs.filter((x) => x.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!j) { t = until; return; }
      jobs = jobs.filter((x) => x !== j);
      t = Math.max(t, j.at);
      j.fn();
    }
  };
  await pass(20_000); // the relay knows the pages that were open
  /** A page here (or elsewhere) that has its voice on. */
  const add = async (id: string, here = true, can: object = {}) => {
    const sent: Sent[] = [];
    const ws = { sent } as unknown as Ws;
    r.join(ws, id, here);
    const say = async (c: object) => { r.onFrame(ws, { type: "vpage", asks: true, audio: true, visible: true, input: false, talk: false, ...c }); await tick(); };
    await say(can);
    return { ws, say, sent, mine: () => sent.filter((f) => f.type === "voice" && !f.elsewhere && !f.end).map((f) => f.id!), signs: () => sent.filter((f) => f.type === "vears").map(({ type: _, ...f }) => f), unheard: () => sent.filter((f) => f.type === "vunheard").at(-1)?.on ?? false,
      ask: async () => { r.onFrame(ws, { type: "vask", n: 1 }); await tick(); }, state: async (id: string, state: "start" | "end") => { r.onFrame(ws, { type: "vclip", id, state }); await tick(); } };
  };
  const on = (e: Parameters<typeof ears.onEvent>[0]) => { ears.onEvent(e); return tick(); };
  const say = async (...evs: Parameters<typeof r.announce>[0][]) => { for (const e of evs) { r.announce(e); await tick(); } };
  const plays = () => calls.filter((c) => c.startsWith("play ")).map((c) => c.slice(5));
  return { r, ears, calls, pass, add, say, plays, watch: async (w: boolean) => { watched = w; turned(); await tick(); }, up: (name: string | null = "air") => on({ name }), started: (id: string) => on({ id, state: "started" }), ended: (id: string) => on({ id, state: "ended" }), no: (id: string) => on({ id, state: "no" }) };
}
/** Watched, a page here with its voice on, and the ears found. */
async function ready() {
  const w = await world();
  const here = await w.add("here");
  await w.up();
  return { ...w, here };
}

describe("the computer that watches reads", () => {
  test("each clip once and in order, the page here silent, with the computer's name on its sign", async () => {
    const { calls, say, plays, started, ended, here, pass } = await ready();
    expect(calls).toEqual(["want"]);
    await say(clip("1"), clip("2", "t1", 1), clip("3", "t1", 2), end());
    await started("1");
    expect(here.signs().at(-1)).toEqual({ state: "speaking", name: "air", managerId: M });
    await ended("1");
    await started("2");
    await ended("2");
    await started("3");
    expect(here.signs()).toHaveLength(1); // without a break between the clips
    await ended("3");
    await pass(30_000);
    expect([plays(), here.mine(), here.signs().at(-1)]).toEqual([["1", "2", "3"], [], { state: "idle" }]);
    expect([here.unheard(), calls.indexOf("load 2") < calls.indexOf("play 2")]).toEqual([false, true]);
  });

  test("the lease is asked again during a long clip, so that no one takes it over", async () => {
    const { say, plays, started, ended, here, pass } = await ready();
    await say(clip("1"), clip("2", "t1", 1), end());
    await started("1");
    await pass(40_000);
    await ended("1");
    await started("2");
    expect([plays(), here.mine()]).toEqual([["1", "2"], []]);
  });

  test("the wish is repeated every minute while it holds, and never without a watcher or with voice off", async () => {
    const { calls, pass, watch, here } = await ready();
    await pass(180_000);
    expect(calls).toEqual(["want", "want", "want", "want"]);
    await watch(false);
    await pass(600_000);
    expect(calls).toHaveLength(4);
    await watch(true);
    expect(calls).toHaveLength(5);
    await here.say({ on: false });
    await pass(600_000);
    expect(calls.slice(5)).toEqual(["want false"]);
  });

  test("a newer reply takes the place of the one that is read, as in a page", async () => {
    const { say, calls, started, plays } = await ready();
    await say(clip("1"), clip("2", "t1", 1));
    await started("1");
    await say(clip("n1", "t2"));
    expect([calls.slice(-2), plays()]).toEqual([["stop", "play n1"], ["1", "n1"]]);
  });
});

describe("the page here reads as before", () => {
  test("when no computer answers: with the line that says where it sounds", async () => {
    const w = await world();
    const here = await w.add("here");
    await w.up(null);
    await w.say(clip("1"));
    expect([here.mine(), here.unheard(), w.plays(), here.signs()]).toEqual([["1"], true, [], []]);
  });

  test("when the host is down", async () => {
    const w = await world({ down: true });
    const here = await w.add("here");
    await w.say(clip("1"));
    expect([here.mine(), w.plays()]).toEqual([["1"], []]);
  });

  test("when nobody watches", async () => {
    const w = await world();
    await w.watch(false);
    const here = await w.add("here");
    await w.say(clip("1"));
    expect([here.mine(), here.unheard(), w.calls]).toEqual([["1"], false, []]);
  });

  test("and a page on the laptop that can sound goes before the ears", async () => {
    const { say, add, plays, here } = await ready();
    const laptop = await add("laptop", false);
    await say(clip("1"));
    expect([laptop.mine(), here.mine(), plays()]).toEqual([["1"], [], []]);
  });

  test("a page on the laptop that can't sound does not", async () => {
    const { say, add, plays } = await ready();
    const laptop = await add("laptop", false, { audio: false });
    await say(clip("1"));
    expect([laptop.mine(), plays()]).toEqual([[], ["1"]]);
  });
});

describe("the buttons on the page here", () => {
  test("Stop: silence there, and nothing later of that reply", async () => {
    const { say, started, calls, pass, plays, here } = await ready();
    await say(clip("1"), clip("2", "t1", 1));
    await started("1");
    await say(STOP);
    expect([calls.at(-1), here.signs().at(-1)]).toEqual(["stop", { state: "idle" }]);
    await say(clip("3", "t1", 2), end());
    await pass(30_000);
    expect([plays(), here.mine()]).toEqual([["1"], []]);
    await say({ ...clip("n1", "t2"), at: 2 });
    expect(plays()).toEqual(["1", "n1"]);
  });

  test("Pause, then Go on: the same clip again from its start, then the rest", async () => {
    const { ears, say, started, ended, calls, pass, plays, here } = await ready();
    await say(clip("1"), clip("2", "t1", 1), clip("3", "t1", 2), end());
    await started("1");
    await ended("1");
    await started("2");
    ears.hand("pause");
    await tick();
    expect([calls.at(-1), here.signs().at(-1)]).toEqual(["stop", { state: "paused", name: "air", managerId: M }]);
    await pass(120_000);
    expect([plays(), here.mine(), here.signs().at(-1)?.state]).toEqual([["1", "2"], [], "paused"]);
    ears.hand("go");
    await tick();
    await started("2");
    expect(here.signs().at(-1)?.state).toBe("speaking");
    await ended("2");
    await started("3");
    await ended("3");
    expect([plays(), here.mine(), here.signs().at(-1)]).toEqual([["1", "2", "2", "3"], [], { state: "idle" }]);
  });

  test("something else than pause and go, or with nothing to read: ignored", async () => {
    const { ears, calls, here } = await ready();
    for (const what of ["pause", "go", "x", null, {}]) ears.hand(what);
    await tick();
    expect([calls, here.signs().filter((s) => s.state !== "idle")]).toEqual([["want"], []]);
  });

  test("Voice off here: the ears stop and get nothing more; on again they are asked again", async () => {
    const { say, started, calls, here, plays, up } = await ready();
    await say(clip("1"), clip("2", "t1", 1));
    await started("1");
    await here.say({ on: false });
    expect(calls.slice(-2).sort()).toEqual(["stop", "want false"]);
    await say(clip("3", "t1", 2), clip("n1", "t2"));
    expect([plays(), here.mine()]).toEqual([["1"], []]);
    await here.say({ on: true });
    await up();
    expect(calls.filter((c) => c === "want")).toHaveLength(2);
  });
});

describe("when it does not work, the page here goes on", () => {
  test("a no before the start: the whole clip and the rest here", async () => {
    const { say, no, up, here, plays } = await ready();
    await say(clip("1"), clip("2", "t1", 1));
    await no("1");
    await up(null);
    expect([plays(), here.mine(), here.signs()]).toEqual([["1"], ["1", "2"], []]);
  });

  test("a break after the start: only the clips that did not begin there", async () => {
    const { say, started, ended, no, up, here } = await ready();
    await say(clip("1"), clip("2", "t1", 1), clip("3", "t1", 2));
    await started("1");
    await ended("1");
    await started("2");
    await no("2");
    await up(null);
    expect(here.mine()).toEqual(["3"]);
  });

  test("the host goes away", async () => {
    const { ears, say, started, here } = await ready();
    await say(clip("1"), clip("2", "t1", 1));
    await started("1");
    ears.lost();
    await tick();
    expect(here.mine()).toEqual(["2"]);
  });

  test("the computer comes back: the next reply is read there again", async () => {
    const { say, no, up, here, plays, pass } = await ready();
    await say(clip("1"), end());
    await no("1");
    await up(null);
    await here.ask();
    await here.state("1", "start");
    await here.state("1", "end");
    await here.say({});
    await pass(60_000);
    await up();
    await say(clip("n1", "t2"));
    expect([here.mine(), plays()]).toEqual([["1"], ["1", "n1"]]);
  });
});

test("the screen is no longer watched: the clip that sounds ends there, the next one is read here", async () => {
  const { say, started, ended, watch, here, calls, plays } = await ready();
  await say(clip("1"), clip("2", "t1", 1));
  await started("1");
  await watch(false);
  expect([calls.includes("stop"), here.mine()]).toEqual([false, []]);
  await ended("1");
  expect([plays(), here.mine()]).toEqual([["1"], ["2"]]);
});
