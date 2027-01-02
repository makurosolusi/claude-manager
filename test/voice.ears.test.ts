import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createEars, MAX_WAITING, OFF_MS, STARTED_MS, type EarsDeps } from "../src/voice/voice.ears.ts";
import { EARS_PART_CHARS, queueEars, soundType, type EarsEvent, type EarsFrame } from "../src/voice/voice.ears.types.ts";

// The host's side of the ears: this Mac ("dev") and computers that watch its screen, joined by lines that carry JSON as the real one does.

const DEV = "192.168.1.9";
const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const wav = (size = 64, mark = 0) => { const b = new Uint8Array(size).fill(mark); b.set(bytes("RIFF"), 0); b.set(bytes("WAVE"), 8); return b; };
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await Bun.sleep(0); };

let t = 0;
let timers: { at: number; fn: () => void }[] = [];
const setTimer = (fn: () => void, ms: number) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; };
async function pass(ms: number) {
  for (const end = t + ms; ; ) {
    const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
    t = next ? next.at : end;
    if (!next) return tick();
    timers = timers.filter((x) => x !== next);
    next.fn();
    await tick();
  }
}

/** One computer with a player that only says what it was told. */
function computer(name: string, o: { watches?: string[]; own?: string[]; small?: EarsDeps["small"] } = {}) {
  const state = { recording: false, talking: false, player: true, watches: o.watches ?? [], looks: 0, silent: false };
  const clips = new Map<string, Uint8Array>();
  const events: EarsEvent[] = [], logs: string[] = [];
  const played: { size: number; type: string; stopped: boolean; end(): void; fail(why: string): void }[] = [];
  const ears = createEars({
    voice: () => ({
      clip: (id) => clips.get(id) ?? null,
      canPlay: () => state.player,
      talking: () => state.talking,
      playClip(audio, type, started) {
        const done = Promise.withResolvers<void>();
        const p = { size: audio.byteLength, type, stopped: false, end: () => done.resolve(), fail: (why: string) => done.reject(new Error(why)) };
        played.push(p);
        if (!state.silent) started();
        return { done: done.promise, stop: () => { p.stopped = true; done.resolve(); } };
      },
    }),
    recording: () => state.recording, emit: (e) => events.push(e), log: (l) => logs.push(l),
    own: () => new Set(["127.0.0.1", ...(o.own ?? [])]), screens: async () => { state.looks++; return state.watches; },
    small: o.small ?? (async (a) => a), now: () => t, setTimer,
  });
  return { name, ears, state, clips, events, logs, played, last: () => events.at(-1) };
}
type Computer = ReturnType<typeof computer>;
/** A line between two; `old`: the other end knows nothing of ears. Returns what went over it and how to break it. */
function join(a: Computer, b: Computer, old = false) {
  const sent: EarsFrame[] = [], back: EarsFrame[] = [];
  const say = (to: Computer, from: string, list: EarsFrame[]) => (f: EarsFrame) => { list.push(f); if (!old) queueMicrotask(() => to.ears.lines.hear(from, JSON.parse(JSON.stringify(f)))); };
  a.ears.lines.open(b.name, b.name, say(b, a.name, sent));
  b.ears.lines.open(a.name, a.name, say(a, b.name, back));
  return { sent, back, cut: () => { a.ears.lines.close(b.name); b.ears.lines.close(a.name); } };
}
const dev = (small?: EarsDeps["small"]) => { const c = computer("dev", { own: [DEV], small }); c.clips.set("c1", wav()); c.clips.set("c2", wav(80)); return c; };

beforeEach(() => { t = 1_000_000; timers = []; });
afterEach(() => { timers = []; });

describe("who the ears are", () => {
  test("the computer that answers with this Mac's address, and of two only the one that watches", async () => {
    const d = dev(), desk = computer("desk"), air = computer("air", { watches: [DEV] });
    join(d, desk);
    const line = join(d, air);
    await d.ears.verb({ want: true });
    await tick();
    expect(d.last()).toEqual({ name: "air" });
    await d.ears.verb({ load: "c1", play: "c1" });
    await tick();
    expect([desk.played.length, air.played.map((p) => [p.size, p.type])]).toEqual([0, [[64, "wav"]]]);
    expect(line.sent.filter((f) => "clip" in f)).toHaveLength(1); // asked for twice, sent once
    air.played[0]!.end();
    await tick();
    expect(d.events.slice(-2)).toEqual([{ id: "c1", state: "started" }, { id: "c1", state: "ended" }]);
  });

  test("another Mac's screen, a loopback address, an older version and no wish at all: nobody", async () => {
    for (const watches of [["192.168.1.77"], ["127.0.0.1"], []]) {
      const d = dev(), air = computer("air", { watches });
      join(d, air);
      await d.ears.verb({ want: true });
      await tick();
      expect(d.last()).toEqual({ name: null });
    }
    const d = dev(), air = computer("air", { watches: [DEV] });
    join(d, air, true);
    await d.ears.verb({ want: true });
    await d.ears.verb({ play: "c1" });
    await tick();
    expect(d.events).toEqual([{ name: null }, { id: "c1", state: "no" }]);
    const quiet = dev();
    join(quiet, air);
    await pass(600_000);
    expect([quiet.events, air.state.looks]).toEqual([[], 0]); // no wish: no look at anything
  });

  test("the name is told at every wish, and is gone when the wish or the computer's word gets old", async () => {
    const d = dev(), air = computer("air", { watches: [DEV] });
    join(d, air);
    await d.ears.verb({ want: true });
    await tick();
    d.events.length = 0;
    await d.ears.verb({ want: true });
    await tick();
    expect(d.events).toEqual([{ name: "air" }]);
    await pass(150_000);
    expect(d.last()).toEqual({ name: null });
  });

  test("a computer that records or has a conversation open says no", async () => {
    for (const why of ["recording", "talking"] as const) {
      const d = dev(), air = computer("air", { watches: [DEV] });
      const line = join(d, air);
      air.state[why] = true;
      await d.ears.verb({ want: true });
      await tick();
      expect([line.back, d.last()]).toEqual([[{ no: why }], { name: null }]);
    }
  });
});

describe("a clip", () => {
  async function pair(small?: EarsDeps["small"]) {
    const d = dev(small), air = computer("air", { watches: [DEV] });
    const line = join(d, air);
    await d.ears.verb({ want: true });
    await tick();
    d.events.length = 0;
    return { d, air, line };
  }

  test("of 3.5 MB arrives whole, in parts, in order", async () => {
    const { d, air, line } = await pair();
    d.clips.set("big", wav(3_500_000, 7));
    await d.ears.verb({ play: "big" });
    await tick();
    const parts = line.sent.filter((f) => "clip" in f);
    expect(parts.map((p) => p.part)).toEqual([...parts.keys()]);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.every((p) => p.of === parts.length && p.data.length <= EARS_PART_CHARS)).toBe(true);
    expect(air.played.map((p) => p.size)).toEqual([3_500_000]);
  });

  test("over 4 MB, or one that is gone: no, and another computer is not asked for a while", async () => {
    for (const id of ["huge", "gone"]) {
      const { d, air } = await pair();
      d.clips.set("huge", wav(4_000_001));
      await d.ears.verb({ play: id });
      await tick();
      expect([air.played.length, d.events]).toEqual([0, [{ id, state: "no" }, { name: null }]]);
    }
  });

  test("no `started` within 4 s: no, silence there, and not used again for 60 s", async () => {
    const { d, air, line } = await pair();
    air.state.silent = true;
    await d.ears.verb({ play: "c1" });
    await pass(STARTED_MS - 1);
    expect(d.events).toEqual([]);
    await pass(1);
    expect(d.events).toEqual([{ id: "c1", state: "no" }, { name: null }]);
    expect([line.sent.at(-1), air.played[0]!.stopped]).toEqual([{ stop: true }, true]);
    await d.ears.verb({ want: true });
    await pass(OFF_MS - 1);
    expect(d.last()).toEqual({ name: null });
    await pass(1);
    expect(d.last()).toEqual({ name: "air" });
  });

  test("the line breaks in the middle: no, silence there, and the off time outlives the line", async () => {
    const { d, air, line } = await pair();
    await d.ears.verb({ play: "c1" });
    await tick();
    line.cut();
    await tick();
    expect(d.events).toEqual([{ id: "c1", state: "started" }, { id: "c1", state: "no" }, { name: null }]);
    expect(air.played[0]!.stopped).toBe(true);
    join(d, air);
    await tick();
    expect(d.last()).toEqual({ name: null });
    await pass(OFF_MS);
    expect(d.last()).toEqual({ name: "air" });
  });

  test("the player there fails after the start: no, never `ended`", async () => {
    const { d, air } = await pair();
    await d.ears.verb({ play: "c1" });
    await tick();
    air.played[0]!.fail("afplay ended with 1");
    await tick();
    expect(d.events).toEqual([{ id: "c1", state: "started" }, { id: "c1", state: "no" }, { name: null }]);
  });

  test("stopped: silent at once, nothing more is said of it, and it can be sent and played again", async () => {
    const { d, air, line } = await pair();
    await d.ears.verb({ play: "c1" });
    await tick();
    await d.ears.verb({ stop: true });
    await tick();
    expect([air.played[0]!.stopped, d.events]).toEqual([true, [{ id: "c1", state: "started" }]]);
    await d.ears.verb({ play: "c1" });
    await tick();
    expect([air.played.length, line.sent.filter((f) => "clip" in f).length]).toEqual([2, 2]);
  });

  test("a stop while it is made small: it is never sent", async () => {
    const made = Promise.withResolvers<Uint8Array>();
    const { d, air, line } = await pair(() => made.promise);
    await d.ears.verb({ play: "c1" });
    d.ears.stop();
    made.resolve(wav());
    await pass(STARTED_MS);
    expect([air.played.length, line.sent.filter((f) => "clip" in f), d.events]).toEqual([0, [], []]);
  });

  test("a recording that begins there ends it; a conversation or a screen no longer watched refuses the next one", async () => {
    const one = await pair();
    await one.d.ears.verb({ play: "c1" });
    await tick();
    one.air.ears.recordingBegan();
    await tick();
    expect([one.air.played[0]!.stopped, one.d.events.at(-2)]).toEqual([true, { id: "c1", state: "no" }]);
    for (const change of [(c: Computer) => { c.state.talking = true; }, (c: Computer) => { c.state.watches = []; }]) {
      const { d, air, line } = await pair();
      change(air);
      t += 5000;
      await d.ears.verb({ play: "c1" });
      await tick();
      expect([air.played.length, d.events]).toEqual([0, [{ id: "c1", state: "no" }, { name: null }]]);
      expect(line.back.at(-1)).toMatchObject({ id: "c1" });
    }
  });

  test("its text and its id are in no log line", async () => {
    const { d, air } = await pair();
    await d.ears.verb({ play: "c1" });
    await tick();
    air.played[0]!.end();
    await tick();
    expect([d.logs, air.logs]).toEqual([["ears: played at air"], []]);
  });
});

describe("what a broken or hostile Mac sends", () => {
  async function victim() {
    const air = computer("air", { watches: [DEV] });
    const back: EarsFrame[] = [];
    air.ears.lines.open("bad", "bad", (f) => back.push(f));
    air.ears.lines.hear("bad", { ask: true });
    await tick();
    back.length = 0;
    return { air, back, hear: (f: unknown) => air.ears.lines.hear("bad", f) };
  }
  const data = (b: Uint8Array) => Buffer.from(b).toString("base64");

  test("wrong types, no sound, parts out of order: nothing is played, and it goes on", async () => {
    const { air, back, hear } = await victim();
    const ok = data(wav());
    const bad: unknown[] = [null, 7, "x", [], {}, { ask: 1 }, { screens: "x" }, { screens: [1, null, {}] }, { no: 5 }, { started: "never" }, { ended: {} }, { play: { a: 1 } }, { play: "../../etc" },
      { clip: "x", part: "0", of: 1, data: ok }, { clip: "x", part: 0, of: 0, data: ok }, { clip: "x", part: 0, of: 1e9, data: ok }, { clip: "x", part: 0, of: 1.5, data: ok }, { clip: "x", part: 1, of: 2, data: ok },
      { clip: "x", part: 0, of: 1, data: 5 }, { clip: "x", part: 0, of: 1, data: "%%%%" }, { clip: "x", part: 0, of: 1, data: data(bytes("#!/bin/sh\necho 12")) }, { clip: "a/b", part: 0, of: 1, data: ok }];
    for (const f of bad) hear(f);
    hear({ play: "x" });
    await tick();
    expect([air.played.length, back]).toEqual([0, [{ no: "player", id: "x" }]]);
    hear({ clip: "good", part: 0, of: 1, data: ok });
    hear({ play: "good" });
    await tick();
    expect(air.played).toHaveLength(1);
  });

  test("5 MB in parts, one part too long, and 1000 clips: over the limits nothing is kept", async () => {
    const { air, back, hear } = await victim();
    const part = data(wav(450_000));
    for (let i = 0; i < 12; i++) hear({ clip: "big", part: i, of: 12, data: part });
    hear({ clip: "long", part: 0, of: 1, data: "A".repeat(EARS_PART_CHARS + 4) });
    for (let i = 0; i < 1000; i++) hear({ clip: `n${i}`, part: 0, of: 1, data: data(wav()) });
    for (const id of ["big", "long", `n${MAX_WAITING}`]) hear({ play: id });
    await tick();
    expect([air.played.length, back.every((f) => "no" in f)]).toEqual([0, true]);
    hear({ play: `n${MAX_WAITING - 1}` });
    await tick();
    expect(air.played).toHaveLength(1);
  });

  test("clips from a Mac that did not ask, or while no screen is watched, are not kept", async () => {
    for (const ask of [false, true]) {
      const air = computer("air");
      air.ears.lines.open("bad", "bad", () => {});
      if (ask) air.ears.lines.hear("bad", { ask: true });
      await tick();
      air.state.watches = [DEV];
      air.ears.lines.hear("bad", { clip: "x", part: 0, of: 1, data: data(wav()) });
      air.ears.lines.hear("bad", { play: "x" });
      await tick();
      expect(air.played).toEqual([]);
    }
  });
});

test("only WAV, MP3 and M4A count as sound", () => {
  expect([wav(), bytes("ID3 x"), new Uint8Array([0xff, 0xfb, 1]), bytes("\0\0\0 ftypM4A "), bytes("RIFF....AVI "), new Uint8Array(), new Uint8Array([0xff])].map(soundType)).toEqual(["wav", "mp3", "mp3", "m4a", null, null, null]);
});

test("a stop goes ahead of the sound that waits, and of nothing else", () => {
  const queue: EarsFrame[] = [];
  for (const f of [{ ask: true }, { clip: "a", part: 0, of: 1, data: "AAAA" }, { play: "a" }, { stop: true }, { play: "b" }] as EarsFrame[]) queueEars(queue, f);
  expect(queue).toEqual([{ ask: true }, { stop: true }, { play: "b" }]);
});
