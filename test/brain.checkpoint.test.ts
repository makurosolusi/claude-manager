import { describe, expect, test } from "bun:test";
import { appendFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Checkpointer, COALESCE_WINDOW_MS, RETRY_DELAYS_MIN, type CheckpointDeps, type DeltaResult } from "../src/brain/brain.checkpoint.ts";
import { CliError } from "../src/cli.error.ts";
import { brainQueueFile, ensureBrainRoot } from "../src/brain/brain.paths.ts";
import { drainQueue } from "../src/brain/brain.queue.ts";
import * as store from "../src/brain/brain.store.ts";
import type { BrainOp } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const KEY = "-proj";
const KEY2 = "-other";
const MIN = 60_000;
const T0 = Date.parse("2026-11-25T10:00:00.000Z"); // a Wednesday
const addState = (text: string): BrainOp => ({ op: "add", section: "state", text });
const delta = (over: Partial<DeltaResult> = {}): DeltaResult => ({ text: "user: hi\nassistant: ok", nextOffset: 100, changed: true, lastAssistantText: "ok", ...over });

/** Fakes for summarize/readDelta/timers; `clock.t` is the injected now. */
function setup(over: Partial<CheckpointDeps> = {}) {
  const clock = { t: T0 };
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const calls = { summarize: 0, readDelta: [] as number[] };
  const fake = {
    summarize: async () => {
      calls.summarize++;
      return { ops: [addState("on step 2")], costUsd: 0.01, model: "haiku" };
    },
    delta: delta(),
  };
  const ck = new Checkpointer({
    summarize: (a) => (over.summarize ?? fake.summarize)(a),
    readDelta: (_p, offset) => {
      calls.readDelta.push(offset);
      return fake.delta;
    },
    parseBrainUpdate: (t) => (t.includes("BRAIN-UPDATE") ? [addState("from update")] : null),
    now: () => clock.t,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      (h as { cleared: boolean }).cleared = true;
    },
    settings: { brainCheckpointMinIntervalMin: 10 },
    model: "haiku",
    ...over,
  });
  const input = (o: Partial<Parameters<Checkpointer["enqueue"]>[0]> = {}) => ({ key: KEY, session: "sess1234abcd", transcriptPath: "/t.jsonl", trigger: "turn_end" as const, ...o });
  return { ck, clock, timers, calls, fake, input };
}

describe("Checkpointer", () => {
  test("turn_end is throttled to one per interval per key; other keys are independent", async () => {
    const { ck, clock, calls, input } = setup();
    expect(ck.enqueue(input())).toEqual({ queued: true });
    clock.t += 9 * MIN;
    expect(ck.enqueue(input())).toEqual({ queued: false, reason: "throttled" });
    expect(ck.enqueue(input({ key: KEY2 })).queued).toBe(true);
    clock.t += 2 * MIN;
    expect(ck.enqueue(input()).queued).toBe(true);
    await ck.whenIdle(KEY);
    await ck.whenIdle(KEY2);
    expect(calls.summarize).toBe(3);
  });

  test("forced triggers of the same kind coalesce within 30 s, different kinds do not", async () => {
    const { ck, clock, input } = setup();
    expect(ck.enqueue(input({ trigger: "compact" })).queued).toBe(true);
    clock.t += COALESCE_WINDOW_MS - 1;
    expect(ck.enqueue(input({ trigger: "compact" }))).toEqual({ queued: false, reason: "coalesced" });
    expect(ck.enqueue(input({ trigger: "session_end" })).queued).toBe(true);
    clock.t += COALESCE_WINDOW_MS;
    expect(ck.checkpointNow(KEY, "sess1234abcd", "/t.jsonl").queued).toBe(true);
    expect(ck.checkpointNow(KEY, "sess1234abcd", "/t.jsonl").reason).toBe("coalesced");
    await ck.whenIdle(KEY);
  });

  test("one key never runs two checkpoints at once", async () => {
    let active = 0;
    let peak = 0;
    const { ck, input } = setup({
      summarize: async () => {
        peak = Math.max(peak, ++active);
        await Bun.sleep(5);
        active--;
        return { ops: [], costUsd: 0, model: "haiku" };
      },
    });
    ck.enqueue(input({ trigger: "compact" }));
    ck.enqueue(input({ trigger: "stop" }));
    ck.enqueue(input({ trigger: "exit" }));
    await Bun.sleep(1);
    expect(ck.status(KEY).running).toBe(true);
    await ck.whenIdle(KEY);
    expect(peak).toBe(1);
    expect(ck.status(KEY).running).toBe(false);
  });

  test("a BRAIN-UPDATE block applies as source update with no model call", async () => {
    const { ck, calls, input } = setup();
    const seen: string[] = [];
    ck.onApplied((e) => seen.push(e.source));
    ck.enqueue(input({ lastAssistantText: "done\n```BRAIN-UPDATE\n{}\n```" }));
    await ck.whenIdle(KEY);
    expect(calls.summarize).toBe(0);
    const b = store.readBrain(KEY);
    expect(b.sections.state[0]).toMatchObject({ text: "from update", src: "update" });
    expect(store.readHistory(KEY)[0]).toMatchObject({ source: "brain-update", trigger: "turn_end", session: "sess1234abcd" });
    expect(seen).toEqual(["brain-update"]);
  });

  test("an empty delta is skipped: no model call, no history, offset still moves", async () => {
    const { ck, fake, calls, input } = setup();
    fake.delta = delta({ text: "", changed: false, nextOffset: 40 });
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    expect(calls.summarize).toBe(0);
    expect(store.readHistory(KEY)).toEqual([]);
    expect(store.readMeta(KEY).offsets).toEqual({ sess1234abcd: 40 });
  });

  test("a model run applies ops, records history with cost, advances the offset and clears failure", async () => {
    const { ck, clock, calls, input } = setup();
    store.writeMeta(KEY, { ...store.readMeta(KEY), offsets: { sess1234abcd: 7 }, failure: { at: "x", cause: "old" } });
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    expect(calls.readDelta).toEqual([7]);
    expect(store.readBrain(KEY).sections.state[0]).toMatchObject({ text: "on step 2", src: "model" });
    expect(store.readHistory(KEY)[0]).toMatchObject({ source: "checkpoint", model: "haiku", cost_usd: 0.01 });
    const meta = store.readMeta(KEY);
    expect(meta.offsets.sess1234abcd).toBe(100);
    expect(meta.failure).toBeUndefined();
    expect(meta.lastCheckpointAt).toBe(new Date(clock.t).toISOString());
    expect(ck.status(KEY)).toMatchObject({ running: false, failure: undefined });
  });

  test("cost accumulates within a week and resets on a new week", async () => {
    const { ck, clock, input } = setup();
    ck.enqueue(input({ trigger: "stop" }));
    clock.t += 2 * MIN;
    ck.enqueue(input({ trigger: "compact" }));
    await ck.whenIdle(KEY);
    expect(ck.status(KEY).costWeek).toEqual({ weekStart: "2026-11-23", usd: 0.02 });
    clock.t += 7 * 24 * 60 * MIN;
    ck.enqueue(input({ trigger: "exit" }));
    await ck.whenIdle(KEY);
    expect(ck.status(KEY).costWeek).toEqual({ weekStart: "2026-11-30", usd: 0.01 });
  });

  test("a 412 re-reads the brain and retries the write once", async () => {
    let writes = 0;
    const { ck, input } = setup({
      store: {
        ...store,
        writeBrain: (key, brain, etag) => {
          if (writes++ === 0) throw new CliError("stale", store.BRAIN_STALE_CODE, "conflict");
          return store.writeBrain(key, brain, etag);
        },
      },
    });
    let summarized = 0;
    const inner = ck as unknown as { deps: CheckpointDeps };
    const orig = inner.deps.summarize;
    inner.deps.summarize = async (a) => (summarized++, orig(a));
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    expect(writes).toBe(2);
    expect(summarized).toBe(1);
    expect(store.readBrain(KEY).sections.state.length).toBe(1);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("failures retry at 1, 5 and 30 min, then set meta.failure", async () => {
    const { ck, clock, timers, input } = setup({
      summarize: async () => {
        throw new Error("claude exited 1");
      },
    });
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    for (const [i, min] of RETRY_DELAYS_MIN.entries()) {
      expect(timers.length).toBe(i + 1);
      expect(timers[i]!.ms).toBe(min * MIN);
      expect(store.readMeta(KEY).failure).toBeUndefined();
      timers[i]!.fn();
      await ck.whenIdle(KEY);
    }
    expect(timers.length).toBe(RETRY_DELAYS_MIN.length);
    const failure = ck.status(KEY).failure;
    expect(failure?.cause).toContain("claude exited 1");
    expect(failure?.at).toBe(new Date(clock.t).toISOString());
  });

  test("a later success cancels the pending retry", async () => {
    let fail = true;
    const { ck, timers, input } = setup({
      summarize: async () => {
        if (fail) throw new Error("boom");
        return { ops: [], costUsd: 0, model: "haiku" };
      },
    });
    ck.enqueue(input({ trigger: "compact" }));
    await ck.whenIdle(KEY);
    fail = false;
    ck.enqueue(input({ trigger: "stop" }));
    await ck.whenIdle(KEY);
    expect(timers[0]!.cleared).toBe(true);
  });
});

describe("drainQueue", () => {
  const line = (n: number) => `${JSON.stringify({ ts: "t", session: `s${n}`, transcript_path: "/t", trigger: "stop" })}\n`;

  test("returns the lines, skips malformed ones and removes the file", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(file, `${line(1)}not json\n{"x":1}\n${line(2)}{"ts":"torn`);
    expect(drainQueue().map((l) => l.session)).toEqual(["s1", "s2"]);
    expect(readdirSync(dirname(file))).toEqual([]);
    expect(drainQueue()).toEqual([]);
  });

  test("a line appended after the rename lands in a fresh queue and is not lost", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(file, line(1));
    expect(drainQueue().length).toBe(1);
    appendFileSync(file, line(2)); // a hook appending right after the drain
    expect(readdirSync(dirname(file))).toEqual(["queue.jsonl"]);
    expect(drainQueue().map((l) => l.session)).toEqual(["s2"]);
  });

  test("picks up the leftover of a drain that crashed", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(`${file}.draining-1-1`, line(1));
    writeFileSync(file, line(2));
    expect(drainQueue().map((l) => l.session)).toEqual(["s1", "s2"]);
  });
});
