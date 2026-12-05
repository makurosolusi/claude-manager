import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { BRAIN_STALE_CODE, readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { brainFile } from "../src/brain/brain.paths.ts";
import { brainFixture, CTX, disposers, KEY, sectionsOf, seed } from "./host.brain.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Before useTempHome: afterEach hooks run in registration order, so disposers run while this test's HOME exists.
afterEach(async () => {
  for (const d of disposers.splice(0).reverse()) await d();
});
const home = useTempHome();
const { rec, setup } = brainFixture(home);

describe("brain verbs", () => {
  test("get returns an empty view with an etag for a new key; an invalid key is not_found", async () => {
    const { h } = setup();
    const view = await h["brain.get"]({ key: KEY }, CTX);
    expect(view).toMatchObject({ key: KEY, updatedAt: null });
    expect(view.etag).toBeString();
    expect(() => h["brain.get"]({ key: "../x" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
  });

  test("put diffs the sections into owner ops; a stale etag is 412, a bad shape 400", async () => {
    const { h } = setup();
    const first = await seed(h);
    expect(first.sections.goal.map((i) => i.text)).toEqual(["Ship v0.6.1"]);
    const goal = first.sections.goal[0]!;
    const next = await h["brain.put"]({ key: KEY, sections: sectionsOf({ goal: [{ id: goal.id, text: "Ship v0.6.2" }] }), etag: first.etag }, CTX);
    expect(next.sections.goal).toEqual([expect.objectContaining({ id: goal.id, text: "Ship v0.6.2" })]);
    expect(next.sections.tasks).toEqual([]);
    expect(() => h["brain.put"]({ key: KEY, sections: sectionsOf({}), etag: first.etag }, CTX)).toThrow(expect.objectContaining({ exitCode: BRAIN_STALE_CODE, reason: "conflict" }));
    expect(() => h["brain.put"]({ key: KEY, sections: { goal: "x" }, etag: next.etag }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(() => h["brain.put"]({ key: KEY, sections: sectionsOf({}), etag: 1 } as never, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
  });

  test("history lists owner writes newest first, honouring limit", async () => {
    const { h } = setup();
    await seed(h);
    await seed(h, { goal: [{ text: "Another" }] });
    const all = await h["brain.history"]({ key: KEY }, CTX);
    expect(all.items).toHaveLength(2);
    expect(all.items.every((l) => l.source === "owner")).toBe(true);
    expect((await h["brain.history"]({ key: KEY, limit: 1 }, CTX)).items).toHaveLength(1);
  });

  test("item pins, unpins and undoes; unknown ids and actions are refused", async () => {
    const { h } = setup();
    const id = (await seed(h)).sections.tasks[0]!.id;
    expect((await h["brain.item"]({ key: KEY, id, action: "pin" }, CTX)).sections.tasks[0]!.pinned).toBe(true);
    expect((await h["brain.item"]({ key: KEY, id, action: "unpin" }, CTX)).sections.tasks[0]!.pinned).toBeFalsy();
    expect(() => h["brain.item"]({ key: KEY, id: "nope", action: "pin" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
    expect(() => h["brain.item"]({ key: KEY, id, action: "drop" as never }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
    const [last] = (await h["brain.history"]({ key: KEY, limit: 1 }, CTX)).items;
    const undone = await h["brain.item"]({ key: KEY, action: "undo", ts: last!.ts }, CTX);
    expect(undone.sections.tasks[0]!.pinned).toBe(true); // the unpin is reverted
    expect(() => h["brain.item"]({ key: KEY, action: "undo" }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
  });

  test("item done finishes an open task and can be undone; a non-task is refused", async () => {
    const { h } = setup();
    const first = await seed(h);
    const id = first.sections.tasks[0]!.id;
    expect((await h["brain.item"]({ key: KEY, id, action: "done" }, CTX)).sections.tasks).toEqual([]);
    const [line] = (await h["brain.history"]({ key: KEY, limit: 1 }, CTX)).items;
    expect(line!.ops).toEqual([{ op: "done", id }]);
    expect((await h["brain.item"]({ key: KEY, action: "undo", ts: line!.ts }, CTX)).sections.tasks.map((i) => i.id)).toEqual([id]);
    expect(() => h["brain.item"]({ key: KEY, id: first.sections.goal[0]!.id, action: "done" }, CTX)).toThrow(/done applies to tasks only/);
  });

  test("merge moves a worktree's notes with author, time, session and pin; both sides undo by their ts", async () => {
    const { h } = setup();
    await seed(h);
    const WT = `${KEY}--claude-worktrees-agent-1`;
    const at = "2026-11-20T00:00:00.000Z";
    const b = emptyBrain();
    b.sections.risks = [{ id: "b1", text: "Flaky upload test", src: "update", at, session: "abc123", pinned: true }];
    b.sections.tasks = [{ id: "b2", text: "Write hooks", src: "model", at }]; // already in the project: left out
    b.seq = 2;
    writeBrain(WT, b, readBrain(WT).etag);
    const r = await h["brain.merge"]({ key: KEY, from: WT }, CTX);
    expect(r).toMatchObject({ moved: 1, skipped: 1 });
    const risk = readBrain(KEY).sections.risks[0]!;
    expect(risk).toMatchObject({ text: "Flaky upload test", src: "update", at, session: "abc123", pinned: true });
    expect(risk.id).not.toBe("b1");
    expect(Object.values(readBrain(WT).sections).flat()).toEqual([]);
    await h["brain.item"]({ key: WT, action: "undo", ts: r.ts.from! }, CTX);
    await h["brain.item"]({ key: KEY, action: "undo", ts: r.ts.key! }, CTX);
    expect(readBrain(KEY).sections.risks).toEqual([]);
    expect(readBrain(WT).sections.risks.map((i) => i.text)).toEqual(["Flaky upload test"]);
    expect(() => h["brain.merge"]({ key: KEY, from: "-other--claude-worktrees-x" }, CTX)).toThrow(/not a worker worktree/);
    expect(() => h["brain.merge"]({ key: KEY, from: WT, by: "manager:m1" }, CTX)).toThrow(/only the owner/);
  });

  test("a merge whose second write fails says so, warns with both keys and no path, and keeps the copy undoable", async () => {
    const { h } = setup();
    await seed(h);
    const WT = `${KEY}--claude-worktrees-agent-2`;
    const b = emptyBrain();
    b.sections.risks = [{ id: "b1", text: "Disk fills up", src: "update", at: "2026-11-20T00:00:00.000Z" }];
    b.seq = 1;
    writeBrain(WT, b, readBrain(WT).etag);
    mkdirSync(`${brainFile(WT)}.${process.pid}.tmp`); // the atomic write's tmp path is taken: the write fails
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() => h["brain.merge"]({ key: KEY, from: WT }, CTX)).toThrow(/Copied 1 notes into the project but couldn't remove them from the worktree \((E|ERR_)[A-Z_]+\)/);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toContain(KEY);
      expect(line).toContain(WT);
      expect(line).not.toContain("/");
    } finally {
      warn.mockRestore();
    }
    expect(readBrain(KEY).sections.risks.map((i) => i.text)).toEqual(["Disk fills up"]);
  });

  test("checkpoint queues a forced run; no transcript yet and unknown managers say why", async () => {
    const { h, recs, idle, calls } = setup();
    recs.push(rec(), rec({ id: "m-none", transcriptPath: null }));
    expect(await h.checkpoint({ managerId: recs[0]!.id }, CTX)).toEqual({ queued: true });
    expect(await h.checkpoint({ managerId: recs[0]!.id }, CTX)).toEqual({ queued: false, reason: "coalesced" });
    expect(await h.checkpoint({ managerId: "m-none" }, CTX)).toEqual({ queued: false, reason: "no transcript yet" });
    expect(() => h.checkpoint({ managerId: "gone" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
    await idle();
    expect(calls.summarize).toBe(1);
  });
});
