import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createRing, resetTrace, traceInfo, traceOn, traceTick, TRACE_KEY, TRACE_SPAN_MS, TRACE_TICK_MS, voiceTrace } from "../src/web/lib/voice.trace.ts";

const store = new Map<string, string>();
const fakeStorage = { getItem: (k: string) => store.get(k) ?? null } as Storage;
const g = globalThis as { localStorage?: Storage };
const had = g.localStorage;

afterEach(() => {
  store.clear();
  resetTrace();
  if (had) g.localStorage = had; else delete g.localStorage;
});

describe("ring buffer", () => {
  test("keeps the latest items, oldest first", () => {
    const r = createRing<number>(3);
    for (let i = 1; i <= 5; i++) r.push(i);
    expect(r.list()).toEqual([3, 4, 5]);
    r.clear();
    r.push(9);
    expect(r.list()).toEqual([9]);
  });
});

describe("voice trace", () => {
  const tick = (t: number) => ({ t, rms: 0.02, play: 0.1, prob: 0.7, step: "none" });

  test("ticks are kept only with cm.voice.debug=1", () => {
    g.localStorage = fakeStorage;
    traceTick(tick(0));
    expect(traceOn()).toBe(false);
    expect(voiceTrace().ticks).toEqual([]);
    store.set(TRACE_KEY, "1");
    traceTick(tick(1000));
    expect(voiceTrace().ticks).toEqual([tick(1000)]);
  });

  test("at most 10 Hz, and only the last 30 s", () => {
    g.localStorage = fakeStorage;
    store.set(TRACE_KEY, "1");
    traceTick(tick(0));
    traceTick(tick(50)); // within the same 100 ms: skipped
    traceTick(tick(100));
    expect(voiceTrace().ticks.map((x) => x.t)).toEqual([0, 100]);
    for (let t = 200; t < 40_000; t += TRACE_TICK_MS) traceTick(tick(t));
    const kept = voiceTrace().ticks;
    expect(kept).toHaveLength(TRACE_SPAN_MS / TRACE_TICK_MS);
    expect(kept.at(-1)!.t - kept[0]!.t).toBe(TRACE_SPAN_MS - TRACE_TICK_MS);
  });

  test("no storage: the trace is off and nothing throws", () => {
    delete g.localStorage;
    expect(traceOn()).toBe(false);
    traceTick(tick(0));
    expect(voiceTrace().ticks).toEqual([]);
  });

  test("info lines are always logged as [barge] and kept", () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    try {
      traceInfo("open", { ec: "true" }, 5);
      expect(info).toHaveBeenCalledWith("[barge] open", { ec: "true" });
      expect(voiceTrace().infos).toEqual([{ t: 5, event: "open", data: { ec: "true" } }]);
    } finally {
      info.mockRestore();
    }
  });
});
