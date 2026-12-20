import { describe, expect, test } from "bun:test";
import { OUTAGE_WORKERS_MAX, outageWorkersNote } from "../src/host/workers.outage.ts";
import { supersedes } from "../src/host/workers.rec.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import type { CarriedWorker, WorkerView } from "../src/host/workers.types.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z"); // test-only
const HOUR = 3600_000;
// test-only fixtures
const carried = (id: string, o: Partial<WorkerView> = {}, type = "coder", prompt = "do the thing"): CarriedWorker => ({
  view: { taskId: id, agentId: id, type, description: "", status: "stopped", by: "host", startedAt: "2026-12-16T08:00:00Z", endedAt: new Date(NOW - HOUR).toISOString(), lastTool: null, unsafe: false, transcriptPath: null, ...o },
  brief: { type, description: "", prompt },
});
const registry = () => new WorkerRegistry({ managerId: "m1", now: () => NOW, writeUnsafe: () => undefined, transcriptOf: () => null });

describe("outage workers note", () => {
  test("lists a host-stopped worker with its type and description and the instruction to relaunch or report", () => {
    const note = outageWorkersNote([carried("w1", { description: "Fix the login bug" })], NOW);
    expect(note).toContain("coder: Fix the login bug: stopped by the outage: relaunch it or report it");
  });

  test("falls back to the start of the brief when there is no description", () => {
    expect(outageWorkersNote([carried("w1", {}, "reviewer", "Review the\ndiff of PR 12")], NOW)).toContain("reviewer: Review the diff of PR 12:");
  });

  test("omits a worker the owner or the manager stopped, and one that is paused", () => {
    const note = outageWorkersNote([carried("w1", { by: "owner", description: "owner stopped" }), carried("w2", { by: "manager", description: "manager stopped" }), carried("w3", { status: "paused", description: "paused" }), carried("w4", { description: "outage victim" })], NOW);
    expect(note).toContain("outage victim");
    expect(note).not.toContain("owner stopped");
    expect(note).not.toContain("manager stopped");
    expect(note).not.toContain("paused");
  });

  test("is empty without an outage victim, and caps the list with a count of the rest", () => {
    expect(outageWorkersNote([], NOW)).toBe("");
    expect(outageWorkersNote([carried("w1", { by: "owner" })], NOW)).toBe("");
    const many = Array.from({ length: OUTAGE_WORKERS_MAX + 3 }, (_, i) => carried(`w${i}`, { description: `job ${i}` }));
    const note = outageWorkersNote(many, NOW);
    expect(note.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(OUTAGE_WORKERS_MAX);
    expect(note).toContain("(3 more)");
  });

  test("omits a worker already noted, one stopped 24 h ago or more, and one with no end time", () => {
    const old = new Date(NOW - 25 * HOUR).toISOString();
    const note = outageWorkersNote([{ ...carried("w1", { description: "noted" }), noted: true }, carried("w2", { description: "days old", endedAt: old }), carried("w3", { description: "no end", endedAt: undefined })], NOW);
    expect(note).toBe("");
  });
});

describe("WorkerRegistry.outageNote", () => {
  test("names a recent host-stopped worker once, then never again (also after a save and reload)", () => {
    const reg = registry();
    reg.importCarried([carried("w1", { description: "QC tester" })]);
    expect(reg.outageNote(NOW)).toContain("coder: QC tester");
    expect(reg.outageNote(NOW)).toBe("");
    const next = registry();
    next.importCarried(reg.exportCarried());
    expect(next.outageNote(NOW)).toBe("");
    expect(next.list()).toHaveLength(1); // still listed and resumable
  });

  test("a worker stopped more than 24 h ago is not named, and stays listed", () => {
    const reg = registry();
    reg.importCarried([carried("w1", { description: "QC tester", endedAt: new Date(NOW - 3 * 24 * HOUR).toISOString() })]);
    expect(reg.outageNote(NOW)).toBe("");
    expect(reg.list()).toHaveLength(1);
  });

  test("a worker relaunched by hand (same type and description, or same prompt) is not named", () => {
    const reg = registry();
    reg.importCarried([carried("w1", { description: "QC tester" }), carried("w2", { description: "other" }, "coder", "same prompt")]);
    reg.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: "t1", name: "Agent", input: { subagent_type: "coder", description: " qc TESTER ", prompt: "x", run_in_background: true } }] });
    reg.onEvent({ type: "message", msgId: "m2", text: "", toolUses: [{ id: "t2", name: "Agent", input: { subagent_type: "coder", description: "d", prompt: "same prompt", run_in_background: true } }] });
    expect(reg.outageNote(NOW)).toBe("");
  });

  test("a live worker of this child is not marked resumed by a similar launch", () => {
    const reg = registry();
    const launch = (id: string) => reg.onEvent({ type: "message", msgId: id, text: "", toolUses: [{ id, name: "Agent", input: { subagent_type: "coder", description: "QC tester", prompt: "x", run_in_background: true } }] });
    launch("t1");
    reg.markControlled("t1", "paused", "owner");
    launch("t2"); // the same task again: t1 is this child's own, still resumable, so it stays carried
    expect(reg.exportCarried().map((w) => w.view.taskId)).toContain("t1");
    reg.importCarried([carried("w1", { description: "QC tester" })]);
    launch("t3"); // a carried one relaunched by hand is superseded
    expect(reg.exportCarried().map((w) => w.view.taskId)).not.toContain("w1");
  });

  test("a nested worker or one of another type does not supersede", () => {
    const reg = registry();
    reg.importCarried([carried("w1", { description: "QC tester" })]);
    reg.onEvent({ type: "worker", parentToolUseId: "p", kind: "assistant", toolUses: [{ id: "t1", name: "Agent", input: { subagent_type: "coder", description: "QC tester", prompt: "x" } }] });
    reg.onEvent({ type: "message", msgId: "m2", text: "", toolUses: [{ id: "t2", name: "Agent", input: { subagent_type: "reviewer", description: "QC tester", prompt: "x" } }] });
    expect(reg.outageNote(NOW)).toContain("QC tester");
  });
});

describe("supersedes", () => {
  const r = (type: string, description: string, prompt: string) => ({ type, description, prompt });
  test("same type with the same description (trimmed, any case) or the same prompt", () => {
    expect(supersedes(r("coder", " A b ", "p1"), r("coder", "a B", "p2"))).toBe(true);
    expect(supersedes(r("coder", "x", "same"), r("coder", "y", "same"))).toBe(true);
    expect(supersedes(r("reviewer", "a", "same"), r("coder", "a", "same"))).toBe(false);
    expect(supersedes(r("coder", "", ""), r("coder", "", ""))).toBe(false);
  });
});
