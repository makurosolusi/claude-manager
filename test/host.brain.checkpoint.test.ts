import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as store from "../src/brain/brain.store.ts";
import { resetFsSafe } from "../src/host/fs.safe.ts";
import { CONTEXT_CHECKPOINT_PCT } from "../src/host/host.brain.ts";
import { brainFixture, disposers, KEY, message, T0, turnEnd } from "./host.brain.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Before useTempHome: afterEach hooks run in registration order, so disposers run while this test's HOME exists.
afterEach(async () => {
  resetFsSafe();
  for (const d of disposers.splice(0).reverse()) await d();
});
const home = useTempHome();
const { projectTranscript, rec, setup, transcript } = brainFixture(home);

describe("a failed save left by the previous host", () => {
  test("start queues one run per failing project, for the chat with unsaved work, and clears the warning", async () => {
    const { brain, recs, idle, calls } = setup();
    const saved = rec({ id: "22222222-2222-4333-8444-555555555555", transcriptPath: transcript("saved.jsonl"), lastEventAt: "2026-11-25T09:59:00Z" });
    const unsaved = rec({ transcriptPath: transcript("unsaved.jsonl"), lastEventAt: "2026-11-25T09:30:00Z" });
    const fine = rec({ id: "33333333-2222-4333-8444-555555555555", brainKey: "-fine" });
    recs.push(saved, unsaved, fine);
    store.writeMeta(KEY, { ...store.readMeta(KEY), offsets: { [saved.id]: statSync(saved.transcriptPath!).size }, failure: { at: "x", cause: "old" } });
    brain.start();
    expect(calls.summarize).toBe(0); // the start does not wait for the model
    await brain.retriesSettled();
    await idle();
    await brain.checkpointer.whenIdle("-fine");
    expect(calls.summarize).toBe(1);
    expect(store.readMeta(KEY).offsets[unsaved.id]).toBe(statSync(unsaved.transcriptPath!).size);
    expect(store.readMeta(KEY).failure).toBeUndefined();
    expect(store.readMeta("-fine").lastCheckpointAt).toBeUndefined();
  });

  const OTHER = "22222222-2222-4333-8444-555555555555";
  const failed = (session: string) => store.writeMeta(KEY, { ...store.readMeta(KEY), failure: { at: "2026-11-25T08:00:00Z", cause: "old", session } });

  test("start takes up the chat whose save failed, and every chat of the project is told it healed", async () => {
    const told: [string, string | null][] = [];
    const { brain, recs, idle } = setup({ pushHealth: (m) => told.push([m.id, brain.healthFacts(m).brainFailure]) });
    const newer = rec({ transcriptPath: transcript("newer.jsonl"), lastEventAt: "2026-11-25T09:59:00Z" });
    const failing = rec({ id: OTHER, transcriptPath: transcript("failing.jsonl") });
    recs.push(newer, failing);
    failed(OTHER);
    expect(brain.healthFacts(newer)).toMatchObject({ brainFailure: "old", brainFailedAt: "2026-11-25T08:00:00Z" });
    brain.start();
    await brain.retriesSettled();
    await idle();
    expect(store.readMeta(KEY).offsets).toEqual({ [OTHER]: statSync(failing.transcriptPath!).size });
    expect(told).toEqual([[newer.id, null], [OTHER, null]]);
  });

  test("start clears a failure whose chat is gone", async () => {
    const { brain, recs, idle, calls } = setup();
    recs.push(rec());
    failed(OTHER);
    brain.start();
    await brain.retriesSettled();
    await idle();
    expect(calls.summarize).toBe(0);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("after /clear, start and Retry save the failed session from its recorded transcript, which no page reads", async () => {
    for (const run of ["start", "retry"] as const) {
      const { brain, recs, idle } = setup();
      const m = rec({ sessionId: "33333333-2222-4333-8444-555555555555" });
      recs.push(m);
      const path = transcript(`before-clear-${run}.jsonl`);
      store.writeMeta(KEY, { ...store.readMeta(KEY), offsets: {}, failure: { at: "x", cause: "old", session: OTHER, transcriptPath: path } });
      expect(JSON.stringify([brain.status(m), store.readBrain(KEY), brain.healthFacts(m)])).not.toContain("before-clear");
      if (run === "start") brain.start();
      else brain.checkpoint(m.id);
      await brain.retriesSettled();
      await idle();
      expect(store.readMeta(KEY).offsets[OTHER]).toBe(statSync(path).size);
      expect(store.readMeta(KEY).failure).toBeUndefined();
    }
  });

  test("a recorded transcript that is gone clears the failure", async () => {
    const { brain, recs, idle, calls } = setup();
    recs.push(rec());
    store.writeMeta(KEY, { ...store.readMeta(KEY), failure: { at: "x", cause: "old", session: OTHER, transcriptPath: join(home.home, "gone.jsonl") } });
    brain.start();
    await brain.retriesSettled();
    await idle();
    expect(calls.summarize).toBe(0);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("Retry from another chat of the project runs the failing one; forgetting that chat clears its failure", async () => {
    const { brain, recs, idle } = setup();
    const mine = rec();
    const failing = rec({ id: OTHER, transcriptPath: transcript("failing.jsonl") });
    recs.push(mine, failing);
    failed(OTHER);
    brain.checkpoint(mine.id);
    await brain.retriesSettled();
    await idle();
    expect(store.readMeta(KEY).offsets[OTHER]).toBe(statSync(failing.transcriptPath!).size);
    expect(store.readMeta(KEY).failure).toBeUndefined();
    failed(OTHER);
    brain.forget(OTHER);
    expect(store.readMeta(KEY).failure).toBeUndefined();
  });

  test("a transcript that cannot be reached right now keeps the failure, on start and on Retry", async () => {
    const { brain, recs, idle, calls, logs } = setup();
    const mine = rec();
    const failing = rec({ id: OTHER, transcriptPath: transcript("failing.jsonl") });
    recs.push(mine, failing);
    resetFsSafe({ source: `process.on("message", (m) => process.send({ id: m.id, ok: false, code: "ETIMEDOUT" }))` });
    for (const transcriptPath of [undefined, join(home.home, "recorded.jsonl")]) {
      store.writeMeta(KEY, { ...store.readMeta(KEY), failure: { at: "x", cause: "old", session: OTHER, transcriptPath } });
      brain.start();
      await brain.retriesSettled();
      expect(store.readMeta(KEY).failure?.session).toBe(OTHER);
    }
    brain.checkpoint(mine.id);
    await brain.retriesSettled();
    await idle();
    expect(store.readMeta(KEY).failure?.session).toBe(OTHER);
    expect(store.readMeta(KEY).offsets[OTHER]).toBeUndefined();
    expect(calls.summarize).toBe(1); // only the clicked chat's own run
    expect(logs.filter((l) => l.includes("cannot be reached"))).toHaveLength(3);
  });

  test("no checkpoint starts when the host stops while a transcript is being looked up", async () => {
    const { brain, recs, idle, calls } = setup();
    const mine = rec();
    recs.push(mine, rec({ id: OTHER, transcriptPath: transcript("failing.jsonl") }));
    failed(OTHER);
    brain.start();
    brain.checkpoint(mine.id);
    brain.beginClose();
    await brain.retriesSettled();
    await idle();
    expect(calls.summarize).toBe(0);
    expect(store.readMeta(KEY).failure?.session).toBe(OTHER);
  });
});

describe("checkpoint triggers", () => {
  test("a turn that changed something checkpoints at its end and emits the brain system event", async () => {
    const { brain, recs, idle, calls, brainEvents } = setup();
    const m = rec();
    recs.push(m);
    brain.onEvent(turnEnd(m.id)); // nothing changed: no checkpoint
    await idle();
    expect(calls.summarize).toBe(0);
    brain.onEvent(message(m.id, "Edit"));
    brain.onEvent(turnEnd(m.id, 10));
    await idle();
    expect(calls.summarize).toBe(1);
    expect(brainEvents()).toEqual([{ type: "system", kind: "brain", text: "Brain updated · 1 changes" }]);
    expect(store.readBrain(KEY).sections.state.map((i) => i.text)).toEqual(["on step 2"]);
    expect(brain.healthFacts(m).contextPct).toBe(10);
  });

  test(`a turn ending at ${CONTEXT_CHECKPOINT_PCT}% context forces a checkpoint even without changes`, async () => {
    const { brain, recs, idle, calls } = setup();
    const m = rec();
    recs.push(m);
    brain.onEvent(turnEnd(m.id, CONTEXT_CHECKPOINT_PCT - 1));
    await idle();
    expect(calls.summarize).toBe(0);
    brain.onEvent(turnEnd(m.id, CONTEXT_CHECKPOINT_PCT));
    await idle();
    expect(calls.summarize).toBe(1);
    expect(store.readHistory(KEY)[0]).toMatchObject({ source: "checkpoint", trigger: "context" });
  });

  test("the context checkpoint fires once per crossing and re-arms when the fill drops or on compact", async () => {
    let t = T0;
    const { brain, recs, idle, calls } = setup({ now: () => t });
    const m = rec();
    recs.push(m);
    const fire = async (pct: number) => {
      t += 31_000; // past the 30 s coalescing window of forced triggers
      appendFileSync(m.transcriptPath!, JSON.stringify({ type: "assistant", uuid: `a${t}`, message: { content: [{ type: "text", text: "more work" }] } }) + "\n"); // a non-empty delta
      brain.onEvent(turnEnd(m.id, pct));
      await idle();
    };
    await fire(85);
    await fire(90);
    await fire(95);
    expect(calls.summarize).toBe(1); // still above 80: no storm
    await fire(40); // dropped: re-armed
    await fire(85);
    expect(calls.summarize).toBe(2);
    await fire(88);
    expect(calls.summarize).toBe(2);
    brain.onEvent({ type: "ev", managerId: m.id, ev: { type: "system", kind: "compact", text: "Context compacted" } });
    await fire(86);
    expect(calls.summarize).toBe(3);
  });

  test("exit checkpoints run normally but are skipped once beginClose() was called", async () => {
    const { brain, recs, idle, calls } = setup();
    const m = rec();
    recs.push(m);
    brain.onExit(m);
    await idle();
    expect(calls.summarize).toBe(1);
    brain.beginClose();
    brain.onExit(rec({ id: "22222222-2222-4333-8444-555555555555" }));
    await idle();
    expect(calls.summarize).toBe(1);
  });

  test("the hook queue drains on start and on demand; bad lines are skipped with a log", async () => {
    const { brain, idle, calls, logs } = setup();
    const S1 = "aaaaaaaa-2222-4333-8444-555555555555";
    const S2 = "bbbbbbbb-2222-4333-8444-555555555555";
    const line = (trigger: string, key: unknown = KEY, session = S1) =>
      JSON.stringify({ ts: "2026-11-25T10:00:00Z", session, transcript_path: projectTranscript(session), trigger, key });
    writeFileSync(join(home.home, "queue.jsonl"), `${line("pre-compact")}\n${line("stop", "bad key!")}\n`);
    brain.start();
    await idle();
    expect(calls.summarize).toBe(1);
    expect(logs.some((l) => l.includes(`skipped a line for session ${S1}`))).toBe(true);
    writeFileSync(join(home.home, "queue.jsonl"), `${line("session-end", KEY, S2)}\n${line("nonsense", KEY, S2)}\n`);
    expect(brain.drain()).toBe(1);
    await idle();
    expect(calls.summarize).toBe(2);
    expect(brain.drain()).toBe(0);
  });

  test("a queue line with a transcript outside claude projects, a traversal or a non-UUID session is rejected and logged", async () => {
    const { brain, idle, calls, logs } = setup();
    const S = "cccccccc-2222-4333-8444-555555555555";
    const base = { ts: "2026-11-25T10:00:00Z", trigger: "stop", key: KEY };
    const outside = transcript(`${S}.jsonl`); // exists, but not under projects/
    projectTranscript("dddddddd-2222-4333-8444-555555555555"); // makes projects/-p exist
    writeFileSync(join(home.claude, `${S}.jsonl`), "{}\n");
    const traversal = `${home.claude}/projects/-p/../../${S}.jsonl`; // test-only: a raw string, not normalised
    const lines = [
      { ...base, session: S, transcript_path: outside },
      { ...base, session: S, transcript_path: traversal },
      { ...base, session: "not-a-uuid", transcript_path: projectTranscript("not-a-uuid") },
    ];
    writeFileSync(join(home.home, "queue.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    expect(brain.drain()).toBe(0);
    await idle();
    expect(calls.summarize).toBe(0);
    expect(logs.filter((l) => l.includes("rejected a line"))).toHaveLength(3);
  });
});

test("forget drops the manager's context fill and its coalescing stamps", async () => {
  const { brain, recs, idle } = setup();
  const m = rec();
  recs.push(m);
  brain.onEvent(turnEnd(m.id, 10));
  expect(brain.healthFacts(m).contextPct).toBe(10);
  expect(brain.checkpoint(m.id).queued).toBe(true);
  expect(brain.checkpoint(m.id)).toEqual({ queued: false, reason: "coalesced" });
  brain.forget(m.id);
  expect(brain.healthFacts(m).contextPct).toBeNull();
  expect(brain.checkpoint(m.id).queued).toBe(true); // the forgotten session's stamp is gone
  await idle();
});

describe("after /clear", () => {
  const CLEARED = "99999999-8888-4777-8666-555555555555"; // test-only

  test("a checkpoint is keyed on the live Claude session, and its event goes to the manager", async () => {
    const { brain, recs, events, idle } = setup();
    const m = rec({ sessionId: CLEARED, transcriptPath: transcript("cleared.jsonl") });
    recs.push(m);
    expect(brain.checkpoint(m.id).queued).toBe(true);
    await idle();
    const offsets = store.readMeta(KEY).offsets;
    expect(Object.keys(offsets)).toEqual([CLEARED]); // never the record id: its offset belongs to the old transcript
    expect(events.find((e) => e.type === "ev")).toMatchObject({ managerId: m.id });
  });
});
