import { describe, expect, test } from "bun:test";
import { reconcileProcesses, type ProcessProbe } from "../src/host/process.reconcile.ts";
import { readBeats, workerHealth, writeBeat } from "../src/policy/heartbeat.ts";
import { workerCounts } from "../src/server/managers.service.ts";
import { useTempHome } from "./test.home.ts";
import { agentCall, BG, MID, reg, result, T0 } from "./workers.registry.fixture.ts";

// A worker the host marked stopped (its session ended, no SubagentStop came) kept its last tool beat: the dashboard read
// that beat as stalled and counted it as running, so the sidebar spinner of an idle manager never stopped.
useTempHome();
const IDLE_MS = 110 * 60_000;
const NO_PROC: ProcessProbe = { scan: () => [], alive: () => false };

/** A background worker `agent1` with a tool beat 110 minutes old, as in the report. */
function running() {
  const made = reg();
  made.r.onEvent(agentCall("toolu_a1", BG));
  made.r.onEvent(result("toolu_a1", "Async agent launched successfully.\nagentId: agent1"));
  writeBeat(MID, "agent1", { v: 1, ts: T0 - IDLE_MS, ev: "tool", type: "tester", tool: "Bash" });
  return made;
}

describe("a worker the host ended is never stalled or running", () => {
  test("a live worker with a quiet beat is stalled and counted (the baseline)", () => {
    running();
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 1, workers: 1 });
  });

  test("markAllStopped (the session ended) closes its beat: no stalled, no running worker", () => {
    const { r } = running();
    expect(r.markAllStopped("child exit")).toBe(1);
    expect(r.find("agent1")?.status).toBe("stopped");
    expect(workerHealth(readBeats(MID).get("agent1")!, T0).state).toBe("done");
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 0, workers: 0 });
  });

  test.each(["stopped", "completed"] as const)("markControlled %s closes the beat", (status) => {
    const { r } = running();
    r.markControlled("agent1", status, "owner");
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 0, workers: 0 });
  });

  test("a failed worker closes its beat", () => {
    const { r } = running();
    r.onEvent({ type: "task", phase: "notification", taskId: "task-9", toolUseId: "toolu_a1", agentId: "agent1", status: "failed" });
    expect(r.find("agent1")?.status).toBe("failed");
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 0, workers: 0 });
  });

  test("an old record (ended, beat written or left stale after) clears on the host's reconcile tick", () => {
    const { r } = running();
    r.markAllStopped("child exit");
    // A tool beat from the worker's last moments lands after the stop was recorded.
    writeBeat(MID, "agent1", { v: 1, ts: T0 - IDLE_MS, ev: "tool", type: "tester", tool: "Bash" });
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 1, workers: 1 });
    reconcileProcesses([{ id: MID, workers: r, cliPid: null }], T0, NO_PROC, () => undefined);
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 0, workers: 0 });
  });

  test("a revived worker (SendMessage) counts again once it beats", () => {
    const { r } = running();
    r.markAllStopped("child exit");
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1", agentId: "agent1", runId: "run2" });
    expect(r.find("agent1")?.status).toBe("running");
    writeBeat(MID, "agent1", { v: 1, ts: T0, ev: "tool", type: "tester", tool: "Bash" });
    r.onEvent({ type: "task", phase: "progress", taskId: "task-9", summary: "working" });
    expect(workerCounts(MID, T0)).toEqual({ stalledWorkers: 0, workers: 1 });
  });
});
