import { describe, expect, test } from "bun:test";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { allChips, chipCapacity, chipState, gridColumns, inlineChips, outcomeLine, splitChips, toggleLabel, turnEntries } from "../src/web/lib/activity.strip.ts";

const w = (o: Partial<WorkerView> & { taskId: string }): WorkerView => ({
  agentId: null, type: "coder", description: "Fix the login", status: "running", by: null, startedAt: "2026-01-01T10:00:00Z",
  lastTool: null, unsafe: false, transcriptPath: null, ...o,
});
const nick = (t: string) => t.toUpperCase();
const entry = (o: Partial<ChangeEntry> & { id: string }): ChangeEntry => ({
  kind: "turn", managerId: "m", turnId: null, at: "2026-01-01T10:05:00Z", state: "done", files: [], added: 0, removed: 0, ...o,
});
const file = (path: string) => ({ path, status: "modified" as const, added: 1, removed: 0, binary: false });

describe("chipState", () => {
  test("maps host statuses to strip states", () => {
    expect(chipState({ status: "running" })).toBe("running");
    expect(chipState({ status: "paused" })).toBe("blocked");
    expect(chipState({ status: "running", stalled: true })).toBe("blocked");
    expect(chipState({ status: "completed" })).toBe("done");
    expect(chipState({ status: "failed" })).toBe("failed");
    expect(chipState({ status: "stopped" })).toBe("stopped");
  });
});

describe("allChips and inlineChips", () => {
  const list = [
    w({ taskId: "old", status: "completed", endedAt: "2026-01-01T09:00:00Z", startedAt: "2026-01-01T08:00:00Z" }),
    w({ taskId: "new", status: "completed", endedAt: "2026-01-01T10:09:00Z", result: "Done it" }),
    w({ taskId: "live", description: " " }),
  ];
  test("live first, then finished newest first; an empty brief falls back to the nickname", () => {
    const chips = allChips(list, nick);
    expect(chips.map((c) => c.taskId)).toEqual(["live", "new", "old"]);
    expect(chips[0]!.title).toBe("CODER");
    expect(chips[1]!.result).toBe("Done it");
  });
  test("a finished worker drops off the strip once it is not recent", () => {
    const now = Date.parse("2026-01-01T10:10:00Z");
    expect(inlineChips(allChips(list, nick), now).map((c) => c.taskId)).toEqual(["live", "new"]);
  });
  test("no workers gives no chips", () => {
    expect(allChips(null, nick)).toEqual([]);
  });
});

describe("splitChips", () => {
  const chips = allChips(Array.from({ length: 6 }, (_, i) => w({ taskId: `t${i}` })), nick);
  test("keeps four and folds the rest", () => {
    const { shown, hidden } = splitChips(chips);
    expect(shown).toHaveLength(4);
    expect(hidden.map((c) => c.taskId)).toEqual(["t4", "t5"]);
  });
  test("nothing hidden at or under the limit", () => {
    expect(splitChips(chips.slice(0, 4)).hidden).toEqual([]);
  });
});

describe("gridColumns and chipCapacity", () => {
  test("columns follow the 220 px minimum cell with 8 px gaps, at least one", () => {
    expect(gridColumns(340)).toBe(1); // a 390 px phone
    expect(gridColumns(448)).toBe(2);
    expect(gridColumns(900)).toBe(3);
    expect(gridColumns(0)).toBe(1);
  });
  test("everything shows within two rows; past that one cell goes to +N more", () => {
    expect(chipCapacity(6, 3)).toBe(6);
    expect(chipCapacity(7, 3)).toBe(5);
    expect(chipCapacity(10, 1)).toBe(1);
    expect(chipCapacity(2, 1)).toBe(2);
    expect(chipCapacity(3, 1)).toBe(1);
  });
});

describe("toggleLabel", () => {
  test("says helper, not Team, in Indonesian", () => {
    setCurrentLang("id");
    expect([toggleLabel(4, false), toggleLabel(0, false)]).toEqual(["4 helper bekerja", "Helper"]);
    setCurrentLang("en");
  });
  test("words for each state", () => {
    expect(toggleLabel(3, false)).toBe("Team · 3 working");
    expect(toggleLabel(0, false)).toBe("Team");
    expect(toggleLabel(3, true)).toBe("Hide");
  });
});

describe("outcomeLine", () => {
  test("sums the distinct files of the turn's entries and points at the turn entry", () => {
    const entries = [
      entry({ id: "task:1", kind: "worker", turnId: "u1", files: [file("a.ts"), file("b.ts")], added: 5, removed: 1 }),
      entry({ id: "u1", files: [file("a.ts")], added: 2, removed: 0 }),
    ];
    expect(outcomeLine(turnEntries(entries, "u1"))).toEqual({ text: "2 files changed +7 −1", entryId: "u1" });
  });
  test("shows nothing when no changes were recorded, the reply is open or untracked", () => {
    expect(outcomeLine([])).toBeNull();
    expect(outcomeLine([entry({ id: "u", state: "open", files: [file("a")] })])).toBeNull();
    expect(outcomeLine([entry({ id: "u", state: "untracked" })])).toBeNull();
    expect(turnEntries([entry({ id: "u" })], null)).toEqual([]);
  });
});
