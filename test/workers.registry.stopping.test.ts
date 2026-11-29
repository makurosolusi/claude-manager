import { describe, expect, test } from "bun:test";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { agentCall, BG, MID, T0 } from "./workers.registry.fixture.ts";

describe("WorkerRegistry", () => {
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
