import { describe, expect, test } from "bun:test";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { VOICE_KEEP_MS, VoiceKeep } from "../src/host/voice.keep.ts";
import { heldUntil, LEASE, leaseEnd, mayHave, silentAt, startUntil } from "../src/server/voice.lease.ts";
import { OldTab, Tab, World } from "./voice.lease.world.ts";

// One page speaks at a time and nothing is lost (docs/plans/one-voice-lease-t2345.md): the cases, then random days with every fault mixed.

const START_MS = LEASE.ms + LEASE.margin;
/** A world whose server has been up for long, with these pages open; the last one, A, was opened last and so reads the next reply. */
async function world(...tabs: ConstructorParameters<typeof Tab>[2][]) {
  const w = new World();
  await w.run(START_MS + 100);
  const made: Tab[] = [];
  for (const [i, o] of tabs.entries()) { made.push(new Tab(w, "ABC"[tabs.length - 1 - i]!, o));await w.run(100); }
  return { w, tabs: made };
}
/** Says a reply of `n` sentences of 2 s: `t0`, `t1` … */
const reply = (w: World, turn: string, n: number, over = true) => { for (let i = 0; i < n; i++) w.say(`${turn}${i}`, turn, i); if (over) w.endTurn(turn, n); };
const heard = (w: World, turn: string) => [...w.heard].filter((id) => id.startsWith(turn)).sort();
const said = (w: World, name: string) => w.log.filter((l) => l.includes(` ${name} sounds `)).map((l) => l.split(" sounds ")[1]!.split(" ")[0]!);
const when = (w: World, text: string) => Number(w.log.find((l) => l.includes(text))?.split(" ")[0] ?? NaN) * 1000;

test("the arithmetic: the server always waits longer than the page may speak, also a page whose timers are late", () => {
  const asked = 1000, answered = 1000;
  expect(leaseEnd(asked, LEASE.ms)).toBeLessThan(heldUntil(answered, LEASE.ms));
  expect(silentAt(leaseEnd(asked, LEASE.ms), true)).toBe(leaseEnd(asked, LEASE.ms) - 1000);
  expect(startUntil(0)).toBe(15_500);
  const [a, b] = [{}, {}];
  expect([mayHave({ by: a, until: 9 }, a, 1), mayHave({ by: a, until: 9 }, b, 8), mayHave({ by: a, until: 9 }, b, 9)]).toEqual([true, false, true]);
});

/** Nothing gets over any line for `ms`; then all of it arrives, in order, as TCP does it. */
function stall(w: World, ms: number) {
  const until = w.t + ms;
  w.delay = () => Math.max(60, until - w.t);
  Object.assign(w, { random: () => Math.max(300, until - w.t) / 300 }); // a clip comes over the same line: up to 300 ms times this
}

describe("a line that hangs and comes back", () => {
  test.each([{ pages: 2, ms: 1000 }, { pages: 2, ms: 3000 }, { pages: 2, ms: 6000 }, { pages: 2, ms: 10_000 }, { pages: 1, ms: 10_000 }])(
    "no sentence is cut and the reply stays where it is (%o)", async ({ pages, ms }) => {
      const { w, tabs } = await world(...Array.from({ length: pages }, () => ({})));
      const a = tabs.at(-1)!;
      for (let i = 0; i < 3; i++) w.say(`t${i}`, "t", i, 8000);
      w.endTurn("t", 3);
      await w.run(3000);
      expect(a.speaking()).toBe("t0");
      stall(w, ms);
      await w.run(60_000);
      expect([a.quiet, said(w, "A"), said(w, "B"), w.overlaps]).toEqual([[], ["t0", "t1", "t2"], [], []]);
    });

  test("6 s of it in the middle of the second of eight sentences: no silence between sentences", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    const all = Array.from({ length: 8 }, (_, i) => `t${i}`);
    for (const [i, id] of all.entries()) w.say(id, "t", i, 3000);
    w.endTurn("t", 8);
    while (a!.speaking() !== "t1") await w.run(100);
    await w.run(1500);
    stall(w, 6000);
    await w.run(60_000);
    const gaps = all.slice(1).map((id, i) => when(w, `A sounds ${id}`) - when(w, `A heard t${i}`));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(500);
    expect([a!.quiet, said(w, "A"), w.overlaps]).toEqual([[], all, []]);
  });
});

describe("the cases", () => {
  test("1. two pages, one reply: one plays, the other shows it as spoken elsewhere", async () => {
    const { w, tabs: [b, a] } = await world({}, {});
    const shown: unknown[] = [];
    b!.socket.on("voice", (f) => shown.push(f.elsewhere));
    reply(w, "t", 2);
    await w.run(6000);
    expect([said(w, "B"), said(w, "A"), heard(w, "t"), shown, w.overlaps]).toEqual([[], ["t0", "t1"], ["t0", "t1"], [true, true], []]);
    expect(a!.state()).toBe("idle");
  });

  test("2. the line of A dies while it speaks: it holds at the end of its lease, then B goes on from the cut sentence", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    for (let i = 0; i < 4; i++) w.say(`t${i}`, "t", i, 20_000);
    w.endTurn("t", 4);
    await w.run(22_000);
    expect(a!.speaking()).toBe("t1");
    await w.act(() => a!.cut(30_000));
    const at = w.t;
    await w.run(30_000);
    expect(a!.quiet[0]! - at).toBeGreaterThan(LEASE.ms - 2000);
    expect(a!.quiet[0]! - at).toBeLessThanOrEqual(LEASE.ms);
    expect(said(w, "B")[0]).toBe("t1");
    expect(when(w, "B sounds t1")).toBeGreaterThan(a!.quiet[0]!);
    await w.run(60_000);
    expect([heard(w, "t"), said(w, "A"), w.overlaps]).toEqual([["t0", "t1", "t2", "t3"], ["t0", "t1"], []]);
  });

  test.each([1001, 1006])("3. A closes with code %d while B waits: B goes on", async (code) => {
    const { w, tabs: [, a] } = await world({}, {});
    reply(w, "t", 3);
    await w.run(3000);
    await w.act(() => a!.close(code === 1001 ? "closed" : "gone", code));
    const at = w.t;
    await w.run(25_000);
    expect(when(w, "B sounds t1") - at).toBeLessThan(code === 1001 ? 1000 : LEASE.ms + LEASE.margin + 1000);
    expect([heard(w, "t"), w.overlaps]).toEqual([["t0", "t1", "t2"], []]);
  });

  test("a report of 300 sentences: the page dies after the 100th, another one goes on with the 101st to the end", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    for (let i = 0; i < 300; i++) w.say(`t${i}`, "t", i, 1000);
    w.endTurn("t", 300);
    while (!w.heard.has("t99")) await w.run(100);
    await w.act(() => a!.close("gone"));
    expect(heard(w, "t")).toHaveLength(100);
    await w.run(400_000);
    const all = Array.from({ length: 300 }, (_, i) => `t${i}`);
    expect([said(w, "B"), heard(w, "t"), w.overlaps]).toEqual([all.slice(100), all.toSorted(), []]);
  });

  test("4. the server restarts and B is back first: silent until A is back or 15.5 s; sentences made meanwhile are heard", async () => {
    for (const back of [true, false]) {
      const { w, tabs: [b, a] } = await world({}, {});
      reply(w, "t", 3, false);
      await w.run(1000);
      w.kill();
      w.say("t3", "t", 3);
      w.endTurn("t", 4);
      if (!back) a!.close("gone");
      w.serve();
      const at = w.t;
      b!.socket.retryNow();
      await w.run(START_MS - 1000);
      const early = said(w, "A").length;
      expect(b!.speaking()).toBeNull();
      await w.run(40_000);
      expect([w.overlaps, w.heard.has("t3")]).toEqual([[], true]);
      if (back) expect(heard(w, "t")).toEqual(["t0", "t1", "t2", "t3"]);
      else expect([Math.round(when(w, "B sounds") - at) >= START_MS, early]).toEqual([true, 1]);
    }
  });

  test("5. A paused: a new reply plays in B, which he uses now; A goes on later", async () => {
    const { w, tabs: [b, a] } = await world({}, {});
    reply(w, "t", 2);
    await w.run(1000);
    await w.act(() => a!.pause());
    await w.run(1000);
    await w.act(() => b!.click());
    await w.run(500);
    reply(w, "n", 1);
    await w.run(5000);
    expect([heard(w, "n"), said(w, "B"), a!.state()]).toEqual([["n0"], ["n0"], "paused"]);
    await w.run(120_000);
    await w.act(() => a!.goOn());
    await w.run(6000);
    expect([heard(w, "t"), said(w, "B"), w.overlaps]).toEqual([["t0", "t1"], ["n0"], []]);
  });

  test.each([{ clicked: false }, { clicked: false, hidden: true }])("6. A dies mid-answer and B was never clicked (%o): B keeps the clip for a click", async (o) => {
    const { w, tabs: [b, a] } = await world(o, {});
    reply(w, "t", 3);
    await w.run(3000);
    await w.act(() => a!.close("gone"));
    await w.run(60_000);
    expect([b!.offers(), b!.speaking()]).toEqual([true, null]);
    await w.act(() => b!.click());
    await w.run(10_000);
    expect([heard(w, "t"), w.overlaps]).toEqual([["t0", "t1", "t2"], []]);
  });

  test("7. voice switched off in the page that speaks: silent at once, and another page takes it", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    reply(w, "t", 3);
    await w.run(3000);
    await w.act(() => a!.voice(false));
    expect(a!.speaking()).toBeNull();
    await w.run(10_000);
    expect([heard(w, "t"), said(w, "B"), w.overlaps]).toEqual([["t0", "t1", "t2"], ["t1", "t2"], []]);
  });

  test("8. Go on pressed while the line is down: it goes on when the line is back", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    reply(w, "t", 2);
    await w.run(1000);
    await w.act(() => a!.pause());
    await w.run(500);
    await w.act(() => a!.cut(0));
    await w.act(() => a!.goOn());
    await w.run(900);
    expect(a!.speaking()).toBeNull();
    await w.run(10_000);
    expect([heard(w, "t"), said(w, "B"), w.overlaps]).toEqual([["t0", "t1"], [], []]);
  });

  test("9. a page of an earlier build beside a new one: never both", async () => {
    const { w } = await world();
    const old = new OldTab(w, "O");
    await w.run(100);
    reply(w, "t", 3);
    await w.run(1000);
    expect(old.speaking()).toBe("t0");
    new Tab(w, "A");
    await w.run(500);
    reply(w, "n", 2);
    await w.run(40_000);
    expect([heard(w, "n"), said(w, "A"), w.overlaps]).toEqual([["n0", "n1"], ["n0", "n1"], []]);
  });

  test("10. one page only, line broken for 5 s: no pause is heard", async () => {
    const { w, tabs: [a] } = await world({});
    reply(w, "t", 6);
    await w.run(3000);
    await w.act(() => a!.cut(5000));
    await w.run(20_000);
    expect([a!.quiet, said(w, "A"), heard(w, "t")]).toEqual([[], ["t0", "t1", "t2", "t3", "t4", "t5"], ["t0", "t1", "t2", "t3", "t4", "t5"]]);
  });

  test.each([{ offset: 180_000 }, { offset: -180_000 }, { hidden: true }])("11. the clock is off, set anew while it speaks, or its timers are late (%o): never two", async (o) => {
    const { w, tabs: [, a] } = await world({ clicked: true }, { ...o });
    if (o.hidden) await w.act(() => a!.click());
    for (let i = 0; i < 3; i++) w.say(`t${i}`, "t", i, 8000);
    w.endTurn("t", 3);
    await w.run(2000);
    const at = w.t;
    if (o.offset) a!.offset = 0;
    await w.act(() => a!.cut(30_000));
    await w.run(60_000);
    if (!o.hidden) expect(a!.quiet[0]! - at).toBeLessThanOrEqual(LEASE.ms);
    expect([heard(w, "t"), w.overlaps]).toEqual([["t0", "t1", "t2"], []]);
  });

  test("12. a stop the host says again to a page that reloads leaves the newer report alone", async () => {
    const { w, tabs: [a] } = await world({});
    reply(w, "old", 2);
    await w.run(1000);
    await w.act(() => w.stopAll());
    reply(w, "t", 60);
    await w.run(5000);
    await w.act(() => a!.close("closed"));
    new Tab(w, "B");
    await w.act(() => w.replay());
    await w.run(150_000);
    expect([heard(w, "t").length, heard(w, "old"), w.log.filter((l) => l.includes("B quiet"))]).toEqual([60, [], []]);
  });

  test("13. the computer sleeps while the page speaks: silent within 250 ms after it wakes, and on only with a new yes", async () => {
    for (const pages of [1, 2]) {
      const { w, tabs } = await world(...Array.from({ length: pages }, () => ({})));
      const a = tabs.at(-1)!;
      for (let i = 0; i < 3; i++) w.say(`t${i}`, "t", i, 10_000);
      w.endTurn("t", 3);
      await w.run(5100); // it asked a moment ago, so its next question is far
      expect(a.speaking()).toBe("t0");
      await w.act(() => a.sleep(20_000));
      await w.run(20_000);
      const woke = w.t;
      a.conn!.toPage = () => undefined; // no answer yet
      await w.run(900);
      expect([a.quiet.length, a.quiet[0]! - woke <= 250, a.speaking()]).toEqual([1, true, null]);
      a.conn!.end(0, 0);
      await w.run(60_000);
      expect([heard(w, "t"), w.overlaps, said(w, "B").length > 0]).toEqual([["t0", "t1", "t2"], [], pages === 2]);
    }
  });

  test("14. a page that closes falls silent and says vbye, nothing else", async () => {
    const { w, tabs: [, a] } = await world({}, {});
    reply(w, "t", 3);
    await w.run(1000);
    w.frames = true;
    const from = w.log.length;
    await w.act(() => a!.close("closed"));
    await w.run(200);
    expect([a!.quiet.length, w.log.slice(from).filter((l) => l.includes(" of A: "))]).toEqual([1, [expect.stringContaining('of A: {"type":"vbye"}')]]);
  });

  /** A conversation in that page with manager `x`, whose clips it takes. */
  const talk = (p: Tab, took: string[] = []) => {
    p.v.claimClips((c) => { if (c.managerId !== "x") return false; took.push(c.id); p.v.clipQueued(c, "talk"); return true; });
    return took;
  };
  const byX = (w: World, id: string) => w.announce({ type: "voice", id, text: "x", at: w.t, managerId: "x", turn: "x", seq: Number(id.slice(1)) });

  test("15. voice switched off during a conversation: another manager's reply stops, the conversation goes on", async () => {
    const { w, tabs: [a] } = await world({});
    const took = talk(a!);
    reply(w, "t", 3);
    await w.run(1000);
    expect(a!.speaking()).toBe("t0");
    await w.act(() => a!.voice(false));
    expect(a!.speaking()).toBeNull();
    await w.run(10_000);
    byX(w, "x0");
    await w.run(1000);
    expect([heard(w, "t"), took]).toEqual([[], ["x0"]]);
  });

  test("16. a conversation ends with clips held: the page asks for the voice no more", async () => {
    const { w, tabs: [a] } = await world({});
    const took = talk(a!);
    byX(w, "x0");
    await w.run(1500);
    expect(took).toEqual(["x0"]);
    await w.act(() => a!.v.claimClips(null));
    await w.run(100);
    w.frames = true;
    await w.run(10_000);
    expect(w.log.filter((l) => l.includes("vask"))).toEqual([]);
  });

  test.each(["C", "B"])("17. A is reloaded mid-reply and B was never clicked: the reply waits in the page he looks at, also when B's line breaks; a click in %s plays it", async (where) => {
    const { w, tabs: [b, a] } = await world({ clicked: false }, {});
    reply(w, "t", 3);
    await w.run(3000);
    await w.act(() => a!.close("closed"));
    await w.run(300);
    expect(b!.offers()).toBe(true);
    const c = new Tab(w, "C", { clicked: false });
    await w.run(1500);
    expect([b!.offers(), c.offers()]).toEqual([false, true]);
    await w.act(() => b!.cut(0));
    await w.run(5000);
    expect([b!.offers(), c.offers()]).toEqual([false, true]);
    await w.act(() => (where === "C" ? c : b!).click());
    await w.run(15_000);
    expect([heard(w, "t"), said(w, where), w.overlaps]).toEqual([["t0", "t1", "t2"], ["t1", "t2"], []]);
  });

  test.each([false, true])("18. the only page is reloaded while it reads (a conversation in it: %p): the new one reads on at once", async (talks) => {
    const { w, tabs: [a] } = await world({});
    if (talks) {
      talk(a!);
      a!.win.addEventListener("pagehide", () => a!.v.claimClips(null)); // as conversation.app.ts ends it, after the goodbye
    }
    reply(w, "t", 3);
    await w.run(3000);
    expect(a!.speaking()).toBe("t1");
    await w.act(() => a!.close("closed"));
    const at = w.t;
    new Tab(w, "B");
    await w.run(10_000);
    expect(when(w, "B sounds t1") - at).toBeLessThan(500);
    expect([heard(w, "t"), said(w, "B"), w.overlaps]).toEqual([["t0", "t1", "t2"], ["t1", "t2"], []]);
  });

  test.each([{ pages: 1, line: true }, { pages: 1, line: false }, { pages: 2, line: true }])("19. he leaves the page and comes back to it as it was (%o): it asks once, and reads on or is silent as the server says", async ({ pages, line }) => {
    const { w, tabs } = await world(...Array.from({ length: pages }, () => ({})));
    const a = tabs.at(-1)!;
    const frames = (type: string) => w.log.slice(from).filter((l) => l.includes(` of A: {"type":"${type}"`)).length;
    w.frames = true;
    let from = w.log.length;
    await w.act(() => a.win.dispatchEvent(new Event("pageshow"))); // of the load itself
    await w.run(100);
    expect(w.log.slice(from)).toEqual([]);
    reply(w, "t", 3);
    await w.run(3000);
    from = w.log.length;
    await w.act(() => a.leave());
    if (!line) await w.act(() => a.cut(0));
    await w.act(() => { a.v.tellPage(true); a.v.tellPage(); });
    await w.run(3000);
    expect([a.speaking(), frames("vbye"), frames("vask"), frames("vpage"), frames("vclip")]).toEqual([null, 1, 0, 0, 0]);
    from = w.log.length;
    await w.act(() => a.comeBack());
    await w.run(900);
    expect(w.log.slice(from).filter((l) => l.includes(" of A: ") && l.includes('"have":'))).toHaveLength(1);
    expect([frames("vask"), a.speaking()]).toEqual(pages === 1 ? [1, "t1"] : [0, null]);
    await w.run(20_000);
    expect([heard(w, "t"), said(w, "B").length > 0, w.overlaps]).toEqual([["t0", "t1", "t2"], pages === 2, []]);
  });

  test("20. a page that is only hidden asks on and reads on", async () => {
    const { w, tabs: [a] } = await world({});
    reply(w, "t", 5);
    await w.run(1000);
    w.frames = true;
    await w.act(() => a!.show(false));
    await w.run(5000);
    expect(w.log.filter((l) => l.includes(' of A: {"type":"vask"')).length).toBeGreaterThanOrEqual(3); // a hidden page's timers run late
    expect([a!.quiet, a!.speaking()]).toEqual([[], "t2"]);
  });

  test("21. voice switched off in another tab of this browser during a conversation: another manager's reply stops, the conversation goes on", async () => {
    const { w, tabs: [a] } = await world({});
    const took = talk(a!);
    reply(w, "t", 3);
    await w.run(1000);
    expect(a!.speaking()).toBe("t0");
    await w.act(() => a!.voiceBeside(false));
    expect(a!.speaking()).toBeNull();
    await w.run(10_000);
    byX(w, "x0");
    await w.run(1000);
    expect([heard(w, "t"), took, a!.v.talking()]).toEqual([[], ["x0"], true]);
  });

  test.each([{ down: 3000, waits: false }, { down: 20_000, waits: true }])("22. the server restarts while the only page reads (%o): it waits only when its lease ran out before the line was back", async ({ down, waits }) => {
    const { w, tabs: [a] } = await world({});
    reply(w, "t", 30);
    await w.run(5000);
    w.kill();
    await w.run(down);
    w.serve();
    const at = w.t;
    a!.socket.retryNow();
    await w.run(START_MS - 500);
    expect(a!.speaking() === null).toBe(waits);
    if (!waits) expect(a!.quiet).toEqual([]);
    await w.run(1500);
    expect([a!.speaking() !== null, w.t - at]).toEqual([true, START_MS + 1000]);
  });
});

describe("the host keeps what was said lately for a dashboard server that starts", () => {
  const ev = (id: string, stop?: true) => ({ type: "voice", id, text: id, at: 1, ...(stop ? { stop } : {}) }) as Extract<HostEvent, { type: "voice" }>;
  test("for a minute, and not past his stop", () => {
    let t = 0;
    const k = new VoiceKeep(() => t);
    k.put(ev("a"));
    t = VOICE_KEEP_MS;
    k.put(ev("b"));
    t++;
    expect(k.lately().map((e) => e.id)).toEqual(["b"]);
    k.put(ev("s", true));
    k.put(ev("c"));
    expect(k.lately().map((e) => e.id)).toEqual(["s", "c"]);
  });
  test("and gives it to the next one that listens to everything", () => {
    const subs = new Subscribers();
    const got: string[] = [];
    subs.emit(ev("a"));
    const off = subs.add(GLOBAL_FEED, (e) => void got.push((e as { id: string }).id));
    subs.emit(ev("b"));
    off();
    subs.add(GLOBAL_FEED, (e) => void got.push((e as { id: string }).id));
    expect(got).toEqual(["a", "b", "a", "b"]);
  });
});

// ---- random days --------------------------------------------------------------------------------------------------------------------
const RUNS = Number(process.env.VOICE_RUNS ?? 500);
const FIRST = Number(process.env.VOICE_SEED ?? 1);
const DAY_MS = 90_000;
/** Longer than every limit there is, with lines that work. */
const CALM_MS = 150_000;

function dice(seed: number): () => number { // mulberry32
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** One random day; what went wrong in it, and how much was said. */
async function day(seed: number) {
  const r = dice(seed);
  const w = new World(r);
  w.frames = RUNS === 1;
  const upTo = (n: number) => Math.floor(r() * n);
  const oneOf = <T,>(l: T[]) => l[upTo(l.length)]!;
  const slow = oneOf([20, 300, 5000]);
  w.delay = () => (r() < 0.2 ? r() * slow : r() * 30);
  const names = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  const open = () => new Tab(w, names.shift() ?? "Z", { clicked: r() < 0.7, hidden: r() < 0.2, offset: oneOf([0, 180_000, -180_000]) });
  const tabs = () => w.pages.filter((p): p is Tab => p instanceof Tab && p.alive);
  /** What he does, he does at a computer that is awake. */
  const at = (fn: (p: Tab) => void) => { const l = tabs().filter((p) => !p.asleep()); if (l.length) fn(oneOf(l)); };
  for (let i = 0, n = 2 + upTo(2); i < n; i++) open();
  if (r() < 0.25) new OldTab(w, "old");
  const newer = r() < 0.5; // days with one long reply and notices, and days where a newer reply replaces the older one
  const excused = new Map<string, string>();
  const known: string[] = [];
  const left = () => known.filter((id) => !w.heard.has(id));
  const excuse = (why: string, ids = left()) => { for (const id of ids) if (!excused.has(id)) excused.set(id, why); };
  let turn = 0, seq = 0, notes = 0, downUntil = 0, upAt = 0;
  /** Since when no page with voice on has said so to the server that runs now; what was said waits a minute for one. */
  let offSince: number | null = null;
  const lookForVoice = () => {
    if (offSince !== null && w.t - offSince >= VOICE_KEEP_MS) excuse("voice off for a minute, no other page", left().filter((id) => w.saidAt.get(id)! <= w.t - VOICE_KEEP_MS));
    if (!w.relay || tabs().some((p) => p.on && p.toldTo === w.relay)) offSince = null; else offSince ??= w.t;
  };
  // Also between what he does: a page tells a new server in its own time.
  const keepLooking = () => { lookForVoice(); w.after(1000, keepLooking); };
  keepLooking();
  /** It drops what it has; the new server was not told of it, and the host no longer says it again. */
  const untold = (p: Tab, why: string) => {
    if (w.relay && p.toldTo !== w.relay) excuse(why, p.has().filter((id) => w.saidAt.get(id)! < upAt - VOICE_KEEP_MS));
  };
  /** What it told the server before, that voice is off, no longer counts. */
  const switchOn = (p: Tab) => { p.toldTo = null; p.voice(true); };
  const speak = () => {
    if (r() < 0.2) { const id = `n${notes++}`; known.push(id); return w.say(id, undefined, undefined, 1000 + upTo(1500)); }
    if (newer && seq > 0 && r() < 0.2) {
      if (r() < 0.8) w.endTurn(`t${turn}`, seq);
      excuse("newer reply", left().filter((id) => id.startsWith("t")));
      turn++;
      seq = 0;
    }
    const id = `t${turn}-${seq}`;
    known.push(id);
    w.say(id, `t${turn}`, seq++, 1000 + upTo(1500));
  };
  const acts: [number, () => void][] = [
    [40, speak],
    [10, () => oneOf(w.pages.filter((p) => p.alive)).cut(oneOf([0, 500, 5000, 30_000]) * r(), oneOf([0, 5000, 30_000]) * r())],
    [4, () => {
      if (!w.relay) return;
      w.kill();
      downUntil = w.t + upTo(6000);
      w.after(downUntil - w.t, () => {
        const has = new Set(tabs().flatMap((p) => p.has()));
        excuse("server gone, no page had it, older than a minute", left().filter((id) => !has.has(id) && w.saidAt.get(id)! < w.t - VOICE_KEEP_MS));
        w.note("server up");
        upAt = w.t;
        w.serve();
        lookForVoice();
      });
    }],
    [10, () => at((p) => p.click())],
    [6, () => at((p) => p.pause())],
    [8, () => at((p) => p.goOn())],
    [6, () => at((p) => p.show(p.hidden()))],
    [3, () => at((p) => {
      if (!p.on) return switchOn(p);
      untold(p, "server started, and the page that had it was switched off before it said so");
      p.voice(false);
    })],
    [4, () => {
      if (tabs().length > 1) at((p) => {
        untold(p, "server started, and the page that had it closed before it said so");
        p.close(oneOf(["closed", "gone"]), oneOf([1001, 1006]), upTo(30_000));
      });
    }],
    [4, () => { if (tabs().length < 3) open(); }],
    [3, () => at((p) => { p.offset += oneOf([180_000, -180_000]); })],
    [1, () => { excuse("stopped"); w.stopAll(); turn++; seq = 0; }],
    [3, () => at((p) => p.sleep(upTo(20_000)))],
    [3, () => { w.note("replay"); if (r() < 0.5) w.fillHub(); w.replay(); }],
  ];
  const all = acts.reduce((n, [p]) => n + p, 0);
  while (w.t < DAY_MS) {
    await w.run(r() * oneOf([300, 2000, 5000]));
    let x = r() * all;
    await w.act(acts.find(([p]) => (x -= p) < 0)![1]);
    lookForVoice();
  }
  // The day is over: the lines work, and he turns to what waits for him.
  await w.run(Math.max(0, downUntil - w.t, ...tabs().map((p) => p.woke - w.t)) + 1);
  if (seq > 0) w.endTurn(`t${turn}`, seq);
  w.note("calm");
  w.delay = () => 20;
  for (const p of tabs()) p.conn?.end(0, 0);
  lookForVoice();
  if (!tabs().some((p) => p.on)) await w.act(() => switchOn(tabs()[0]!));
  for (const end = w.t + CALM_MS; w.t < end; ) {
    await w.run(5000);
    if (w.pages.some((p) => p.speaking() !== null)) continue;
    const waits = tabs().find((p) => p.offers()) ?? tabs().find((p) => p.v.pausedByOwner());
    if (waits) await w.act(() => (waits.v.pausedByOwner() ? waits.goOn() : waits.click()));
  }
  excuse("sent to an earlier build on a dead line", left().filter((id) => w.missed.has(id)));
  return { overlaps: w.overlaps, lost: left().filter((id) => !excused.has(id)), excused: [...excused].filter(([id]) => !w.heard.has(id)), said: known.length, heard: known.length - left().length, log: w.log };
}

test(`${RUNS} random days from seed ${FIRST}: never two voices, and no sentence is lost`, async () => {
  const bad: string[] = [];
  const why = new Map<string, number>();
  let said = 0, heardAll = 0;
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
    const d = await day(seed);
    said += d.said;
    heardAll += d.heard;
    for (const [, reason] of d.excused) why.set(reason, (why.get(reason) ?? 0) + 1);
    if (d.overlaps.length) bad.push(`seed ${seed}: two voices ${d.overlaps[0]}`);
    if (d.lost.length) bad.push(`seed ${seed}: lost ${d.lost.join(" ")}`);
    if (RUNS === 1) console.log(d.log.join("\n"));
  }
  console.log(`seeds ${FIRST}-${FIRST + RUNS - 1}: ${said} sentences, ${heardAll} heard, not heard for a reason: ${JSON.stringify(Object.fromEntries(why))}, bad: ${bad.length}`);
  expect(bad).toEqual([]);
}, 600_000);
