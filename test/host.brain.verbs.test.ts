import { afterEach, describe, expect, test } from "bun:test";
import { BRAIN_STALE_CODE } from "../src/brain/brain.store.ts";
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
