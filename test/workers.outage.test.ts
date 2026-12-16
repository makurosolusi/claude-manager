import { describe, expect, test } from "bun:test";
import { OUTAGE_WORKERS_MAX, outageNoteFor, outageWorkersNote } from "../src/host/workers.outage.ts";
import type { CarriedWorker, WorkerView } from "../src/host/workers.types.ts";

// test-only fixtures
const carried = (id: string, o: Partial<WorkerView> = {}, type = "coder", prompt = "do the thing"): CarriedWorker => ({
  view: { taskId: id, agentId: id, type, description: "", status: "stopped", by: "host", startedAt: "2026-12-16T08:00:00Z", lastTool: null, unsafe: false, transcriptPath: null, ...o },
  brief: { type, description: "", prompt },
});

describe("outage workers note", () => {
  test("lists a host-stopped worker with its type and description and the instruction to relaunch or report", () => {
    const note = outageWorkersNote([carried("w1", { description: "Fix the login bug" })]);
    expect(note).toContain("coder: Fix the login bug: stopped by the outage: relaunch it or report it");
  });

  test("falls back to the start of the brief when there is no description", () => {
    expect(outageWorkersNote([carried("w1", {}, "reviewer", "Review the\ndiff of PR 12")])).toContain("reviewer: Review the diff of PR 12:");
  });

  test("omits a worker the owner or the manager stopped, and one that is paused", () => {
    const note = outageWorkersNote([carried("w1", { by: "owner", description: "owner stopped" }), carried("w2", { by: "manager", description: "manager stopped" }), carried("w3", { status: "paused", description: "paused" }), carried("w4", { description: "outage victim" })]);
    expect(note).toContain("outage victim");
    expect(note).not.toContain("owner stopped");
    expect(note).not.toContain("manager stopped");
    expect(note).not.toContain("paused");
  });

  test("is empty without an outage victim, and caps the list with a count of the rest", () => {
    expect(outageWorkersNote([])).toBe("");
    expect(outageWorkersNote([carried("w1", { by: "owner" })])).toBe("");
    const many = Array.from({ length: OUTAGE_WORKERS_MAX + 3 }, (_, i) => carried(`w${i}`, { description: `job ${i}` }));
    const note = outageWorkersNote(many);
    expect(note.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(OUTAGE_WORKERS_MAX);
    expect(note).toContain("(3 more)");
  });

  test("an unreadable saved file leaves the note out with one log line naming the manager", () => {
    const log: string[] = [];
    expect(outageNoteFor("bad id!", (l) => log.push(l))).toBe("");
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("bad id!");
  });
});
