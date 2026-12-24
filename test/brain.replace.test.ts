import { describe, expect, test } from "bun:test";
import { toNote } from "../src/brain/brain.notes.project.ts";
import { applyOps, archivedIn } from "../src/brain/brain.ops.ts";
import { parseBrain, renderBrain } from "../src/brain/brain.render.ts";
import { emptyBrain, isValid, type Brain, type BrainOp } from "../src/brain/brain.types.ts";

const NOW = "2026-12-25T10:00:00.000Z";
const TODAY = "2026-12-25";
const agent = { source: "update" as const, session: "3f2a91c0", now: NOW };
const owner = { source: "owner" as const, now: NOW };
const facts = { since: "2026-12-03", until: "2027-01-31", from: "chat:3f2a91c0/msg-1" };

/** b1 agent note with facts, b2 agent note, b3 and b4 agent decisions, b5 owner note. */
function sample(): Brain {
  const b = applyOps(emptyBrain(), [
    { op: "add", section: "state", text: "Budget is 200k", ...facts },
    { op: "add", section: "state", text: "The limit moved to 300k" },
    { op: "add", section: "decisions", text: "Use SQLite for storage" },
    { op: "add", section: "decisions", text: "Keep notes in markdown files" },
  ], agent).brain;
  return applyOps(b, [{ op: "add", section: "donts", text: "Never deploy on Friday" }], owner).brain;
}

const replace = (id: string, by: string): BrainOp => ({ op: "replace", id, by });

describe("fact fields", () => {
  test("survive an edit, a move and an archive", () => {
    const edited = applyOps(sample(), [{ op: "update", id: "b1", text: "Budget is 250k" }], agent).brain;
    expect(edited.sections.state[0]).toMatchObject(facts);
    expect(parseBrain(renderBrain(edited))).toEqual(edited);
    const item = edited.sections.state[0]!;
    const moved = applyOps(edited, [{ op: "restore", section: "risks", item, index: 0 }], owner).brain;
    expect(parseBrain(renderBrain(moved)).sections.risks[0]).toMatchObject(facts);
    const gone = applyOps(moved, [{ op: "remove", id: "b1" }], agent);
    const back = applyOps(gone.brain, gone.inverse, owner).brain;
    expect(back.sections.risks[0]).toEqual(item);
    const replaced = applyOps(moved, [replace("b1", "b2")], agent);
    expect(replaced.rolled[0]).toMatchObject({ since: facts.since, from: facts.from });
    expect(toNote("k", "risks", replaced.rolled[0]!, {})).toMatchObject({ since: facts.since, until: TODAY, from: facts.from, replacedBy: "b2" });
  });

  test("bad dates and from values are refused on ops and ignored in the file", () => {
    const bad = [{ since: "2026-13-01" }, { until: "2026-02-30" }, { until: "tomorrow" }, { from: "inbox#x" }, { from: "chat:abc" }, { from: "http://x" }];
    for (const f of bad) {
      const add = applyOps(emptyBrain(), [{ op: "add", section: "state", text: "x", ...f }], agent);
      expect(add.rejected).toHaveLength(1);
      const item = { ...sample().sections.state[1]!, ...f };
      expect(applyOps(sample(), [{ op: "restore", section: "state", item, index: 0 }], owner).rejected).toHaveLength(1);
      const [key, value] = Object.entries(f)[0]!;
      const md = renderBrain(sample()).replace("id:b2 ", `id:b2 ${key}:${value} `);
      expect(renderBrain(parseBrain(md))).toBe(renderBrain(sample()));
    }
    for (const from of ["inbox#30", "T-1341", "chat:abc-1/9"]) {
      expect(applyOps(emptyBrain(), [{ op: "add", section: "state", text: "x", from }], agent).brain.sections.state[0]!.from).toBe(from);
    }
  });
});

describe("replace", () => {
  test("archives the old note as replaced, and undo and redo work", () => {
    const start = sample();
    const res = applyOps(start, [replace("b1", "b2")], agent);
    expect(res.rejected).toEqual([]);
    expect(res.brain.sections.state.map((i) => i.id)).toEqual(["b2"]);
    const line = { ops: res.applied, rolled: res.rolled };
    expect(archivedIn([line], res.brain)).toEqual([{ ...start.sections.state[0]!, section: "state", until: TODAY, replacedBy: "b2" }]);
    const undone = applyOps(res.brain, res.inverse, owner);
    expect(undone.brain).toEqual(start);
    expect(renderBrain(undone.brain)).toBe(renderBrain(start));
    const redone = applyOps(undone.brain, undone.inverse, owner);
    expect(redone.brain).toEqual(res.brain);
    expect(redone.rolled).toEqual(res.rolled);
  });

  test("an agent may not replace an owner-written or pinned note; the owner may", () => {
    const pinned = applyOps(sample(), [{ op: "pin", id: "b1", pinned: true }], owner).brain;
    for (const [brain, id] of [[pinned, "b1"], [sample(), "b5"]] as const) {
      const res = applyOps(brain, [replace(id, "b2")], agent);
      expect(res.rejected[0]!.reason).toContain("ask the owner");
      expect(res.brain).toEqual(brain);
      expect(applyOps(brain, [replace(id, "b2")], owner).applied).toHaveLength(1);
    }
  });

  test("an agent decision is replaced by a decision, not by a plain note", () => {
    expect(applyOps(sample(), [replace("b3", "b4")], agent).applied).toHaveLength(1);
    expect(applyOps(sample(), [replace("b3", "b2")], agent).rejected[0]!.reason).toContain("ask the owner");
    expect(applyOps(sample(), [replace("b3", "b2")], owner).applied).toHaveLength(1);
  });

  test("refuses when the replacing note is missing, archived, expired or the note itself", () => {
    const archived = applyOps(sample(), [{ op: "remove", id: "b2" }], agent).brain;
    const expired = sample();
    expired.sections.state[1]!.until = "2026-12-24";
    for (const [brain, by] of [[sample(), "b99"], [archived, "b2"], [expired, "b2"], [sample(), "b1"]] as const) {
      const res = applyOps(brain, [replace("b1", by)], owner);
      expect(res.rejected).toHaveLength(1);
      expect(res.brain).toEqual(brain);
    }
  });

  test("isValid is false past until or when replaced", () => {
    expect(isValid({}, TODAY)).toBe(true);
    expect(isValid({ until: TODAY }, TODAY)).toBe(true);
    expect(isValid({ until: "2026-12-24" }, TODAY)).toBe(false);
    expect(isValid({ replacedBy: "b2" }, TODAY)).toBe(false);
  });
});
