import { describe, expect, test } from "bun:test";
import { createAutosaveMarks } from "../src/server/workspace.autosave.marks.ts";
import type { HostCaller } from "../src/server/workspace.http.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function setup(afterMs = 30) {
  const marks: { phase: string; id: string }[] = [];
  const call: HostCaller = async (req) => {
    if (req.verb !== "changes.mark") throw new Error(`unexpected verb ${req.verb}`);
    marks.push({ phase: req.args.phase, id: req.args.id });
    return { tracked: true };
  };
  return { marks, m: createAutosaveMarks(call, afterMs) };
}

describe("autosave marks", () => {
  test("N saves with one edit id give one before and one after mark", async () => {
    const { marks, m } = setup();
    for (let i = 0; i < 4; i++) {
      const r = await m.run("/p", "Edit a.ts", "e1", () => i);
      expect(r).toEqual({ value: i, tracked: true });
      await sleep(5);
    }
    expect(marks.map((x) => x.phase)).toEqual(["before"]);
    await sleep(80);
    expect(marks.map((x) => x.phase)).toEqual(["before", "after"]);
    expect(new Set(marks.map((x) => x.id)).size).toBe(1);
  });

  test("without an edit id every save gets its own pair", async () => {
    const { marks, m } = setup();
    await m.run("/p", "Edit a.ts", null, () => 1);
    await m.run("/p", "Edit a.ts", null, () => 2);
    await sleep(20);
    expect(marks.map((x) => x.phase).sort()).toEqual(["after", "after", "before", "before"]);
    expect(new Set(marks.map((x) => x.id)).size).toBe(2);
  });

  test("a new edit id after the burst closed starts a new entry", async () => {
    const { marks, m } = setup(10);
    await m.run("/p", "x", "e1", () => 1);
    await sleep(40);
    await m.run("/p", "x", "e1", () => 2);
    await sleep(40);
    expect(marks.map((x) => x.phase)).toEqual(["before", "after", "before", "after"]);
  });

  test("an edit id with unsafe characters or over 64 characters is ignored", async () => {
    const { marks, m } = setup(1000);
    await m.run("/p", "x", "../etc/passwd", () => 1);
    await m.run("/p", "x", "a".repeat(65), () => 1);
    await sleep(10);
    expect(marks.map((x) => x.phase).sort()).toEqual(["after", "after", "before", "before"]);
    await m.run("/p", "x", "a".repeat(64), () => 1);
    expect(marks.filter((x) => x.phase === "before")).toHaveLength(3);
  });

  test("flush closes every open burst once and stops the timers", async () => {
    const { marks, m } = setup(1000);
    await m.run("/p", "x", "e1", () => 1);
    await m.run("/q", "x", "e2", () => 1);
    await m.flush();
    expect(marks.filter((x) => x.phase === "after")).toHaveLength(2);
    await m.flush();
    expect(marks.filter((x) => x.phase === "after")).toHaveLength(2);
  });
});
