import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { Checkpointer, COALESCE_WINDOW_MS, RETRY_DELAYS_MIN, type CheckpointDeps, type DeltaResult } from "../src/brain/brain.checkpoint.ts";
import { CliError } from "../src/cli.error.ts";
import { brainQueueFile, ensureBrainRoot } from "../src/brain/brain.paths.ts";
import { checkQueueLine, drainQueue, type QueueLine } from "../src/brain/brain.queue.ts";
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
        writeBrain: (key, brain, etag, line) => {
          if (writes++ === 0) throw new CliError("stale", store.BRAIN_STALE_CODE, "conflict");
          return store.writeBrain(key, brain, etag, line);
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
    expect(timers.length).toBe(RETRY_DELAYS_MIN.length + 1);
    const failure = ck.status(KEY).failure;
    expect(failure?.cause).toContain("claude exited 1");
    expect(failure?.at).toBe(new Date(clock.t).toISOString());
  });

  const failing = () => setup({ summarize: async () => { throw new Error("claude exited 1"); } });

  test("after the last delay it goes on every 30 min, and the failure keeps the time the trouble began", async () => {
    const { ck, clock, timers, input } = failing();
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    let began: string | undefined;
    for (let i = 0; i < 6; i++) {
      timers.at(-1)!.fn();
      await ck.whenIdle(KEY);
      began ??= ck.status(KEY).failure?.at;
      clock.t += 30 * MIN;
    }
    expect(timers.map((t) => t.ms / MIN)).toEqual([1, 5, 30, 30, 30, 30, 30]);
    expect(began).toBeDefined();
    expect(ck.status(KEY).failure?.at).toBe(began!);
    ck.close();
    expect(timers.at(-1)!.cleared).toBe(true);
  });

  test("the failure names its session; another session's success or empty delta leaves it, its own clears it and each change is told", async () => {
    const told: (string | undefined)[] = [];
    let broken = true;
    const { ck, timers, input } = setup({
      summarize: async () => {
        if (broken) throw new Error("claude exited 1");
        return { ops: [], costUsd: 0, model: "haiku" };
      },
      onFailureChange: () => told.push(store.readMeta(KEY).failure?.session),
    });
    ck.enqueue(input({ session: "a", forced: true }));
    await ck.whenIdle(KEY);
    for (let i = 0; i < RETRY_DELAYS_MIN.length + 1; i++) {
      timers.at(-1)!.fn();
      await ck.whenIdle(KEY);
    }
    expect(store.readMeta(KEY).failure?.session).toBe("a");
    expect(told).toEqual(["a"]); // recorded once, not on every retry
    broken = false;
    ck.enqueue(input({ session: "b", forced: true }));
    await ck.whenIdle(KEY);
    ck.enqueue(input({ session: "b", forced: true, trigger: "stop" })); // nothing new: empty delta
    await ck.whenIdle(KEY);
    expect(store.readMeta(KEY).failure?.session).toBe("a");
    timers.at(-1)!.fn();
    await ck.whenIdle(KEY);
    expect(store.readMeta(KEY).failure).toBeUndefined();
    expect(told).toEqual(["a", undefined]);
  });

  test("a run in flight when its session is abandoned records nothing and is not retried", async () => {
    let fail = () => {};
    const { ck, timers, input } = setup({ summarize: () => new Promise((_, reject) => (fail = () => reject(new Error("claude exited 1")))) });
    ck.enqueue(input({ session: "a", forced: true }));
    await Bun.sleep(0);
    ck.abandon(KEY, "a");
    fail();
    await ck.whenIdle(KEY);
    expect(timers).toHaveLength(0);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("a transcript that is gone ends the job and clears its failure", async () => {
    const gone = () => {
      throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT", path: "/gone.jsonl" });
    };
    const { ck, timers, input } = setup({ readDelta: gone });
    store.writeMeta(KEY, { ...store.readMeta(KEY), failure: { at: "x", cause: "old", session: "a" } });
    ck.enqueue(input({ session: "a", transcriptPath: "/gone.jsonl", forced: true }));
    await ck.whenIdle(KEY);
    expect(timers).toHaveLength(0);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("an empty delta clears a recorded failure", async () => {
    const { ck, fake, input } = setup();
    store.writeMeta(KEY, { ...store.readMeta(KEY), failure: { at: "x", cause: "old" } });
    fake.delta = delta({ changed: false, text: "", nextOffset: 0 });
    ck.enqueue(input({ trigger: "manual" }));
    await ck.whenIdle(KEY);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("the owner's Retry replaces the pending retry: one live timer", async () => {
    const { ck, timers, input } = failing();
    ck.enqueue(input());
    await ck.whenIdle(KEY);
    ck.checkpointNow(KEY, "sess1234abcd", "/t.jsonl");
    expect(timers[0]!.cleared).toBe(true); // gone at the press, not only when the new run ends
    await ck.whenIdle(KEY);
    expect(timers.filter((t) => !t.cleared).length).toBe(1);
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

  test("retries are per session: one session's success keeps another's pending retry", async () => {
    let failFor = new Set(["sessAAAA"]);
    const { ck, timers, input } = setup({
      summarize: async (a) => {
        if (failFor.has(String(a.delta))) throw new Error("boom");
        return { ops: [], costUsd: 0, model: "haiku" };
      },
    });
    const a = { session: "sessAAAA", trigger: "compact" as const };
    const withDelta = (text: string) => ({ ...delta({ text }) });
    const fakeDelta = ck as unknown as { deps: CheckpointDeps };
    fakeDelta.deps.readDelta = (p) => withDelta(p === "/a" ? "sessAAAA" : "ok");
    ck.enqueue(input({ ...a, transcriptPath: "/a" }));
    await ck.whenIdle(KEY);
    expect(timers).toHaveLength(1);
    ck.enqueue(input({ session: "sessBBBB", trigger: "stop", transcriptPath: "/b" }));
    await ck.whenIdle(KEY);
    expect(timers[0]!.cleared).toBe(false); // B succeeded; A's retry is still pending
    failFor = new Set();
    timers[0]!.fn();
    await ck.whenIdle(KEY);
    expect(timers[0]!.cleared).toBe(true); // A's own success clears its timer
  });

  test("cost of a failed run (is_error envelope) and of a failed write is still counted", async () => {
    let n = 0;
    const { ck, input } = setup({
      summarize: async () => {
        if (n++ === 0) throw Object.assign(new Error("not logged in"), { costUsd: 0.02 });
        return { ops: [addState("x")], costUsd: 0.03, model: "haiku" };
      },
      store: {
        ...store,
        writeBrain: () => {
          throw new Error("disk full");
        },
      },
    });
    ck.enqueue(input({ trigger: "compact" }));
    await ck.whenIdle(KEY);
    expect(ck.status(KEY).costWeek.usd).toBe(0.02);
    ck.enqueue(input({ trigger: "stop" }));
    await ck.whenIdle(KEY);
    expect(ck.status(KEY).costWeek.usd).toBe(0.05); // the write failed after the model ran; its cost still counts
  });
});

describe("drainQueue", () => {
  const line = (n: number) => `${JSON.stringify({ ts: "t", session: `s${n}`, transcript_path: "/t", trigger: "stop" })}\n`;

  const drain = () => {
    const out: QueueLine[] = [];
    drainQueue((l) => void out.push(...l));
    return out;
  };

  test("returns the lines, skips malformed ones and removes the file", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(file, `${line(1)}not json\n{"x":1}\n${line(2)}{"ts":"torn`);
    expect(drain().map((l) => l.session)).toEqual(["s1", "s2"]);
    expect(readdirSync(dirname(file))).toEqual([]);
    expect(drain()).toEqual([]);
  });

  test("a line appended after the rename lands in a fresh queue and is not lost", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(file, line(1));
    expect(drain().length).toBe(1);
    appendFileSync(file, line(2)); // a hook appending right after the drain
    expect(readdirSync(dirname(file))).toEqual(["queue.jsonl"]);
    expect(drain().map((l) => l.session)).toEqual(["s2"]);
  });

  test("picks up the leftover of a drain that crashed", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(`${file}.draining-1-1`, line(1));
    writeFileSync(file, line(2));
    expect(drain().map((l) => l.session)).toEqual(["s1", "s2"]);
  });

  test("a failing consumer keeps its file and later ones; consumed files stay gone and the retry finds the rest", () => {
    ensureBrainRoot();
    const file = brainQueueFile();
    writeFileSync(`${file}.draining-1-1`, line(1));
    writeFileSync(`${file}.draining-1-2`, line(2));
    writeFileSync(file, line(3));
    const seen: string[] = [];
    expect(() =>
      drainQueue((lines) => {
        if (lines[0]!.session === "s2") throw new Error("enqueue failed");
        seen.push(...lines.map((l) => l.session));
      }),
    ).toThrow("enqueue failed");
    expect(seen).toEqual(["s1"]);
    const left = readdirSync(dirname(file));
    expect(left).toHaveLength(2);
    expect(left).toContain("queue.jsonl.draining-1-2");
    expect(drain().map((l) => l.session)).toEqual(["s2", "s3"]);
  });
});

describe("checkQueueLine", () => {
  const SESSION = "11111111-2222-4333-8444-555555555555";
  const projects = () => join(claudeDir(), "projects", "-p");
  const make = (name = `${SESSION}.jsonl`) => {
    mkdirSync(projects(), { recursive: true });
    writeFileSync(join(projects(), name), "{}\n");
    return join(projects(), name);
  };

  test("accepts a transcript of the session under projects and returns its real path", () => {
    const path = make();
    expect(checkQueueLine({ session: SESSION, transcript_path: path })).toEqual({ path: realpathSync(path) });
  });

  test("rejects a bad session id, a foreign path, a traversal, a symlink escape and a name mismatch", () => {
    const path = make();
    expect(checkQueueLine({ session: "s-1", transcript_path: path })).toHaveProperty("reason");
    const outside = join(claudeDir(), `${SESSION}.jsonl`);
    writeFileSync(outside, "{}\n");
    expect(checkQueueLine({ session: SESSION, transcript_path: outside })).toHaveProperty("reason");
    expect(checkQueueLine({ session: SESSION, transcript_path: join(projects(), "..", "..", `${SESSION}.jsonl`) })).toHaveProperty("reason");
    const link = join(projects(), "22222222-2222-4333-8444-555555555555.jsonl");
    symlinkSync(outside, link);
    expect(checkQueueLine({ session: "22222222-2222-4333-8444-555555555555", transcript_path: link })).toHaveProperty("reason");
    expect(checkQueueLine({ session: "33333333-2222-4333-8444-555555555555", transcript_path: path })).toHaveProperty("reason");
    expect(checkQueueLine({ session: SESSION, transcript_path: join(projects(), "missing.jsonl") })).toHaveProperty("reason");
  });
});
