import { describe, expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalWorkers } from "../src/host/workers.ledger.ts";
import { WORKER_RESULT_MAX, workerResult } from "../src/host/workers.registry.ts";
import { useTempHome } from "./test.home.ts";
import { agentCall, BG, MID, reg, result, T0 } from "./workers.registry.fixture.ts";

const home = useTempHome();
const ENDED = new Date(T0).toISOString();
const SECRET = `sk-ant-api03-${"Ab1".repeat(20)}`; // test-only
const FG = { subagent_type: "coder", description: "Fix it", prompt: "p" };

describe("registry: call id, end and result", () => {
  test("a running worker has its call id, and no end or result", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", FG));
    expect(r.list()[0]).toMatchObject({ toolUseId: "t1", status: "running" });
    expect(Object.keys(r.list()[0]!)).not.toContain("endedAt");
    expect(Object.keys(r.list()[0]!)).not.toContain("result");
  });

  test("a returned call keeps the report, without Claude Code's trailer", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", FG));
    r.onEvent(result("t1", "All done.\nagentId: a1 (use SendMessage)\n<usage>9</usage>"));
    expect(r.find("t1")).toMatchObject({ status: "completed", endedAt: ENDED, result: "All done." });
  });

  test("a failed call keeps its error", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", BG));
    r.onEvent(result("t1", "No such agent", true));
    expect(r.find("t1")).toMatchObject({ status: "failed", result: "No such agent", endedAt: ENDED });
  });

  test("a background report comes from its task event; the launch receipt and a repeated description are not results", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", BG));
    r.onEvent(result("t1", "Async agent launched successfully.\nagentId: a1"));
    r.onEvent({ type: "task", phase: "notification", taskId: "a1", toolUseId: "t1", status: "stopped", summary: BG.description });
    expect(r.find("t1")!.result).toBeUndefined();
    const b = reg().r;
    b.onEvent(agentCall("t1", BG));
    b.onEvent({ type: "task", phase: "updated", taskId: "a1", toolUseId: "t1", status: "completed" });
    b.onEvent({ type: "task", phase: "notification", taskId: "a1", toolUseId: "t1", status: "completed", summary: "Found 3 bugs" });
    expect(b.find("a1")).toMatchObject({ result: "Found 3 bugs", endedAt: ENDED, toolUseId: "t1" });
  });

  test("a new run clears the old end and result; a pause is not an end", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", BG));
    r.onEvent({ type: "task", phase: "notification", taskId: "a1", runId: "1", toolUseId: "t1", status: "completed", summary: "First" });
    r.onEvent({ type: "task", phase: "started", taskId: "a1", runId: "2" });
    expect([r.find("a1")!.status, r.find("a1")!.endedAt, r.find("a1")!.result]).toEqual(["running", undefined, undefined]);
    r.markControlled("a1", "paused", "owner");
    expect(r.find("a1")!.endedAt).toBeUndefined();
    r.markControlled("a1", "stopped", "owner");
    expect(r.find("a1")!.endedAt).toBe(ENDED);
  });

  test("a carried worker keeps the three fields", () => {
    const a = reg().r;
    a.onEvent(agentCall("t1", BG));
    a.onEvent({ type: "task", phase: "started", taskId: "a1", toolUseId: "t1" });
    a.markAllStopped("test");
    const b = reg().r;
    b.carryFrom(a);
    expect(b.find("a1")).toMatchObject({ toolUseId: "t1", endedAt: ENDED });
  });
});

describe("masking", () => {
  test("a secret never reaches the view, even where the cut falls inside it", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", FG));
    r.onEvent(result("t1", `Set API_KEY=${SECRET} and done`));
    expect(r.find("t1")!.result).not.toContain("sk-ant");
    const cut = workerResult(`${"word ".repeat(98)}${SECRET} tail`)!;
    expect(cut).not.toContain("sk-ant");
    expect(workerResult("word ".repeat(300))!.length).toBe(WORKER_RESULT_MAX);
  });

  test("nothing reported is null", () => {
    expect([workerResult("  "), workerResult("agentId: a1"), workerResult("Async agent launched successfully.")]).toEqual([null, null, null]);
  });
});

test("a terminal worker's end comes from its ledger; it has no call id or result", () => {
  const ledgerPath = join(home.home, "ledger.jsonl");
  writeFileSync(ledgerPath, "");
  const w = new TerminalWorkers({ managerId: MID, ledgerPath, transcriptOf: () => null, writeFile: () => {} });
  const add = (o: object) => appendFileSync(ledgerPath, `${JSON.stringify({ agent_id: "a1", agent_type: "coder", ...o })}\n`);
  add({ ts: T0 - 1000, ev: "subagent_start" });
  expect(w.find("a1")!.endedAt).toBeUndefined();
  add({ ts: T0, ev: "subagent_stop" });
  expect(w.find("a1")!.endedAt).toBe(ENDED);
  expect([w.find("a1")!.result, w.find("a1")!.toolUseId]).toEqual([undefined, undefined]);
  add({ ts: T0 + 1000, ev: "subagent_start" });
  expect(w.find("a1")!.endedAt).toBeUndefined();
});
