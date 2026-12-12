import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { learnFromLoops } from "../src/lessons/lessons.learn.ts";
import { emptyLessons } from "../src/lessons/lessons.store.ts";
import { drainResult, LOOP_REPLAN_REASON, watchDrainPath } from "../src/policy/policy.drain.ts";
import type { EpisodeLine } from "../src/supervise/episodes.log.ts";
import type { Finding } from "../src/supervise/watchdog.detect.ts";
import { WatchLadder, type WatchTarget } from "../src/supervise/watchdog.ladder.ts";
import { DRAIN_GRACE_MS } from "../src/supervise/watchdog.rules.ts";
import { writeWatchDrain } from "../src/host/workers.unsafe.ts";
import { useTempHome } from "./test.home.ts";
import { MID, MIN, recorder, T0 } from "./watchdog.fixture.ts";

useTempHome();
const target = (o: Partial<WatchTarget> = {}): WatchTarget => ({
  managerId: MID, agentId: "ag1", taskId: "task-1", role: "coder", rid: "r-ag1", unsafe: false, tokens: 5,
  line: (f) => `[watch ${f.detail}]`, title: (f) => `${f.kind}: coder r-ag1`, ...o,
});
const loop = (replan?: 1 | 2): Finding => ({ kind: "loop", clear: replan === undefined, detail: "loop", suggest: "s", ...(replan ? { replan } : {}) });

describe("ladder: loop re-plan", () => {
  test("loop 1 is a one-shot deny: no alert, never a drain, never a hard stop, even much later", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [loop(1)], T0);
    expect(r.drains).toEqual(["ag1:loop:1"]);
    expect(r.alerts).toEqual([]);
    for (const at of [MIN, DRAIN_GRACE_MS, 10 * MIN, 30 * MIN]) await l.step(target(), [], T0 + at);
    expect(r.stops).toEqual([]);
    expect(r.episodes.some((e) => e.action === "drain" || e.action === "stop")).toBe(false);
    l.close(MID, "ag1", T0 + 31 * MIN);
    expect(r.undrains).toEqual(["ag1"]);
  });

  test("loop 2 also alerts the manager, still without a stop", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [loop(2)], T0);
    expect(r.drains).toEqual(["ag1:loop:2"]);
    expect(r.alerts).toHaveLength(1);
    await l.step(target(), [], T0 + 5 * MIN);
    expect(r.stops).toEqual([]);
  });

  test("loop 3 goes through the ladder: drain, then stop after the grace", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [loop()], T0);
    expect(r.drains).toEqual(["ag1:loop"]);
    await l.step(target(), [], T0 + DRAIN_GRACE_MS);
    expect(r.stops).toEqual(["task-1"]);
  });

  test("an unsafe worker, or auto-act off, gets no deny", async () => {
    for (const o of [{ t: { unsafe: true }, auto: true }, { t: {}, auto: false }]) {
      const { r, deps } = recorder();
      await new WatchLadder({ ...deps, autoAct: o.auto }).step(target(o.t), [loop(1), loop(2)], T0);
      expect(r.drains).toEqual([]);
    }
  });
});

describe("hook: the one-shot deny", () => {
  const call = { session_id: MID, tool_name: "Bash", tool_input: { command: "ls" }, agent_id: "ag1" };

  test("parallel tool calls see exactly one deny; the next call and level 2 behave", () => {
    writeWatchDrain(MID, [{ id: "ag1", kind: "loop:1" }]);
    const results = [0, 1, 2].map(() => drainResult(call, {}));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.reason).toBe(LOOP_REPLAN_REASON);
    expect(drainResult(call, {})).toBeNull();
    writeWatchDrain(MID, [{ id: "ag1", kind: "loop:2" }]);
    expect(drainResult(call, {})?.reason).toBe(LOOP_REPLAN_REASON);
    expect(drainResult(call, {})).toBeNull();
    expect(existsSync(watchDrainPath(MID))).toBe(true);
  });

  test("a loop drain (kind loop) is not one-shot", () => {
    writeWatchDrain(MID, [{ id: "ag1", kind: "loop" }]);
    expect(drainResult(call, {})).not.toBeNull();
    expect(drainResult(call, {})).not.toBeNull();
  });
});

describe("lessons from loop episodes", () => {
  const ep = (agentId: string, o: Partial<EpisodeLine> = {}): EpisodeLine => ({ at: new Date(T0).toISOString(), key: MID, agentId, role: "coder", kind: "loop", step: "auto-stop", tokens: 0, id: `loop-${agentId}-1`, ...o });

  test("one lesson per role, one hit per worker; repeats of the same worker add nothing", () => {
    const a = learnFromLoops(emptyLessons(), [ep("agent-aaaaaaaa"), ep("agent-aaaaaaaa", { id: "x" }), ep("agent-bbbbbbbb")], T0);
    expect(a.changed).toBe(true);
    expect(a.file.items).toHaveLength(1);
    expect(a.file.items[0]).toMatchObject({ kind: "loop", role: "coder", hits: 2 });
    expect(learnFromLoops(a.file, [ep("agent-aaaaaaaa")], T0).changed).toBe(false);
  });

  test("other kinds and the alert step teach nothing", () => {
    expect(learnFromLoops(emptyLessons(), [ep("a", { kind: "polling" }), ep("b", { step: "alert" })], T0).changed).toBe(false);
  });
});
