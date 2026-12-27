import { describe, expect, test } from "bun:test";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { agentCall, BG, MID, T0 } from "./workers.registry.fixture.ts";

describe("WorkerRegistry", () => {
  test("resumedAt is set each time an ended worker runs again, never while running, and is carried", () => {
    let now = T0;
    const make = () => new WorkerRegistry({ managerId: MID, now: () => now, writeUnsafe: () => undefined, transcriptOf: () => null });
    const r = make();
    const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1", runId: "run-1" });
    r.markControlled("task-9", "running", "manager");
    expect(r.find("task-9")).not.toHaveProperty("resumedAt");

    r.markControlled("task-9", "stopped", "owner");
    now = T0 + 40 * 60_000;
    r.markControlled("task-9", "running", "owner");
    now = T0 + 41 * 60_000;
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", runId: "run-2" }); // already running
    expect(r.find("task-9")).toMatchObject({ startedAt: at(0), resumedAt: at(40) });

    r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "completed" });
    now = T0 + 90 * 60_000;
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", runId: "run-3" });
    expect(r.find("task-9")).toMatchObject({ startedAt: at(0), resumedAt: at(90) });

    r.markControlled("task-9", "stopped", "owner");
    const next = make();
    next.carryFrom(r);
    expect(next.find("task-9")?.resumedAt).toBe(at(90));
  });

  test("the over-size warning is timed from the latest resume, else from the start", () => {
    let now = T0;
    const r = new WorkerRegistry({ managerId: MID, now: () => now, writeUnsafe: () => undefined, transcriptOf: () => null });
    r.onEvent(agentCall("toolu_a1", { ...BG, prompt: "size S ≈30 min" }));
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1" });
    const warnings = (min: number) => ((now = T0 + min * 60_000), r.find("task-9")?.warnings);
    const over = ["Over its size: S (≈30 min), running 1 h 10 min"];
    expect(warnings(70)).toEqual(over);

    r.markControlled("task-9", "stopped", "owner");
    now = T0 + 120 * 60_000;
    r.markControlled("task-9", "running", "owner");
    expect(warnings(122)).toBeUndefined();
    expect(warnings(190)).toEqual(over);
  });

  describe("stopping timeout", () => {
    /** Fake timers: `fire()` runs the oldest pending one. */
    function timed(retry: () => Promise<unknown>) {
      const pending = new Map<number, () => void>();
      let n = 0;
      const calls: string[] = [];
      const r = new WorkerRegistry({
        managerId: MID, now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null, log: () => undefined,
        retryStop: async (id) => (calls.push(id), retry()),
        setTimer: (fn) => (pending.set(++n, fn), n),
        clearTimer: (h) => void pending.delete(h as number),
      });
      r.onEvent(agentCall("toolu_a1", BG));
      r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1" });
      r.markControlled("task-9", "stopping", "owner");
      const fire = async () => {
        const [k, fn] = [...pending][0]!;
        pending.delete(k);
        fn();
        await Promise.resolve();
        await Promise.resolve();
      };
      return { r, pending, calls, fire };
    }

    test("timeout retries stop_task once, then goes back to running with a note", async () => {
      const t = timed(() => Promise.reject(new Error("no ack")));
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")?.status).toBe("stopping");
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")).toMatchObject({ status: "running", lastNote: "stop not confirmed by the manager" });
      expect(t.pending.size).toBe(0);
    });

    test("an acked retry confirms nothing (the CLI acks unknown ids): retry, then revert", async () => {
      const t = timed(async () => "ack");
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")?.status).toBe("stopping");
      await t.fire();
      expect(t.r.find("task-9")).toMatchObject({ status: "running", lastNote: "stop not confirmed by the manager" });
      expect(t.pending.size).toBe(0);
    });

    test("a stopped task event after the retry still confirms it", async () => {
      const t = timed(async () => "ack");
      await t.fire();
      t.r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "stopped" });
      expect(t.r.find("task-9")).toMatchObject({ status: "stopped", by: "owner" });
      expect(t.pending.size).toBe(0);
    });

    test("a confirmation before the timeout keeps it stopped and clears the timer", async () => {
      const t = timed(async () => "ack");
      t.r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "stopped" });
      expect(t.pending.size).toBe(0);
      expect(t.r.find("task-9")?.status).toBe("stopped");
      expect(t.calls).toEqual([]);
    });

    test("a new Stop (back to stopping) re-arms; the note clears", async () => {
      const t = timed(() => Promise.reject(new Error("no ack")));
      await t.fire();
      await t.fire();
      t.r.markControlled("task-9", "stopping", "owner");
      expect(t.r.find("task-9")).not.toHaveProperty("lastNote");
      expect(t.pending.size).toBe(1);
    });

    test("dispose clears the timers", () => {
      const t = timed(async () => "ack");
      expect(t.pending.size).toBe(1);
      t.r.dispose();
      expect(t.pending.size).toBe(0);
    });
  });
});
