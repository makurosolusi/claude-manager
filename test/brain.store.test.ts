import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { applyOps, archivedIn, brainProblems } from "../src/brain/brain.ops.ts";
import { nearDuplicate } from "../src/brain/brain.score.ts";
import { brainDir, brainFile, brainQueueFile, brainRoot, checkBrainKey } from "../src/brain/brain.paths.ts";
import { appendHistory, listBrains, readBrain, readHistory, readMeta, undo, weekStartOf, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { BRAIN_CAPS, emptyBrain, type Brain, type BrainOp, type BrainSectionId } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";

const NOW = "2026-11-28T10:00:00.000Z";
const KEY = "-Users-bip-proj";
const model = { source: "model" as const, now: NOW };
const owner = { source: "owner" as const, now: NOW };
const add = (section: BrainSectionId, text: string): BrainOp => ({ op: "add", section, text });
const fill = (b: Brain, section: BrainSectionId, n: number) => applyOps(b, Array.from({ length: n }, (_, i) => add(section, `${section} ${i}`)), owner).brain;

describe("applyOps rules", () => {
  test("pinned items are immutable for models, not for the owner", () => {
    let b = applyOps(emptyBrain(), [add("state", "on step 2")], model).brain;
    b = applyOps(b, [{ op: "pin", id: "b1", pinned: true }], owner).brain;
    const r = applyOps(b, [{ op: "update", id: "b1", text: "x" }, { op: "remove", id: "b1" }], model);
    expect(r.rejected.map((x) => x.reason)).toEqual(["item is pinned", "item is pinned"]);
    expect(r.brain).toEqual(b);
    expect(applyOps(b, [{ op: "update", id: "b1", text: "on step 3" }], owner).brain.sections.state[0]!.text).toBe("on step 3");
    expect(applyOps(b, [{ op: "pin", id: "b1", pinned: false }], model).rejected[0]!.reason).toBe("pin is owner-only");
  });

  test("decisions are add-only for models", () => {
    const b = applyOps(emptyBrain(), [{ op: "add", section: "decisions", text: "use bun", why: "fast" }], model).brain;
    expect(b.sections.decisions[0]!.text).toBe("use bun: why fast");
    const r = applyOps(b, [{ op: "update", id: "b1", text: "use node" }, { op: "remove", id: "b1" }], model);
    expect(r.rejected.map((x) => x.reason)).toEqual(["decisions are append-only", "decisions are append-only"]);
    expect(applyOps(b, [{ op: "remove", id: "b1" }], owner).brain.sections.decisions).toEqual([]);
  });

  test("any number of ops is taken, from a model too", () => {
    const ops = Array.from({ length: 22 }, (_, i) => add("tasks", `t${i}`));
    for (const o of [model, owner]) expect(applyOps(emptyBrain(), ops, o).applied).toHaveLength(22);
  });

  test("a non-owner write or restore never rolls an owner's note: model notes first, then its own", () => {
    const mixed = applyOps(fill(emptyBrain(), "risks", 14), [add("risks", "by model")], model).brain;
    const one = applyOps(mixed, [add("risks", "newer")], { ...model, source: "update" });
    expect(one.rolled.map((i) => i.text)).toEqual(["by model"]);
    const owned = fill(emptyBrain(), "risks", 15);
    expect(applyOps(owned, [add("risks", "newer")], model).rolled.map((i) => i.text)).toEqual(["newer"]);
    const taken = applyOps(one.brain, [{ op: "remove", id: "b16" }], owner);
    const full = applyOps(taken.brain, [add("risks", "owner's new one")], owner).brain;
    expect(applyOps(full, taken.inverse, owner).rolled.map((i) => i.text)).toEqual(["newer"]);
    // File cap too.
    const big = applyOps(emptyBrain(), [add("state", "short"), ...Array.from({ length: 50 }, (_, i) => add("decisions", `${i} ${"y".repeat(290)}`))], owner).brain;
    const r = applyOps(big, Array.from({ length: 10 }, (_, i) => add("state", `${i} ${"z".repeat(280)}`)), model);
    const kept = (b: Brain) => b.sections.decisions.length + b.sections.state.filter((i) => i.src === "owner").length;
    expect([kept(r.brain), brainProblems(r.brain)]).toEqual([kept(big), []]);
  });

  test("a model or manager never changes or removes a note the owner wrote, only marks a task done", () => {
    const b = applyOps(emptyBrain(), [add("state", "owner line"), add("tasks", "owner task")], owner).brain;
    for (const who of [model, { ...model, source: "update" as const }]) {
      const r = applyOps(b, [{ op: "update", id: "b1", text: "x" }, { op: "remove", id: "b1" }, { op: "update", id: "b2", text: "y" }, { op: "remove", id: "b2" }], who);
      expect([r.applied, r.brain, r.rejected.every((x) => x.reason === "only the owner can change a note the owner wrote")]).toEqual([[], b, true]);
      expect(applyOps(b, [{ op: "done", id: "b2" }], who).brain.sections.tasks).toEqual([]);
    }
    expect(applyOps(b, [{ op: "update", id: "b1", text: "x" }], owner).brain.sections.state[0]).toMatchObject({ text: "x", src: "owner" });
  });

  test("a full section rolls its oldest unpinned note; all pinned archives the new one; both undo", () => {
    const b = fill(emptyBrain(), "tasks", 30);
    const over = { ...structuredClone(b), seq: 31 }; // hand-edited past the cap, all pinned: the new note is archived, nothing else moves
    over.sections.tasks = over.sections.tasks.concat({ ...over.sections.tasks[0]!, id: "b31" }).map((i) => ({ ...i, pinned: true }));
    const o = applyOps(over, [add("tasks", "extra")], model);
    expect([o.rejected, o.rolled.map((i) => i.text), brainProblems(o.brain, over)]).toEqual([[], ["extra"], []]);
    expect(o.brain.sections).toEqual(over.sections);
    const t = applyOps(b, [add("tasks", "one more")], owner);
    expect([t.rejected, t.rolled.map((i) => [i.id, i.section])]).toEqual([[], [["b1", "tasks"]]]);
    expect(applyOps(t.brain, t.inverse, owner).brain.sections).toEqual(b.sections);
    const pinned = applyOps(fill(emptyBrain(), "risks", 15), Array.from({ length: 15 }, (_, i): BrainOp => ({ op: "pin", id: `b${i + 1}`, pinned: true })), owner).brain;
    const r = applyOps(pinned, [add("risks", "one more")], model);
    expect([r.rejected, r.rolled.map((i) => i.id)]).toEqual([[], ["b16"]]);
    const u = applyOps(r.brain, r.inverse, owner);
    expect([u.rejected, u.brain.sections]).toEqual([[], pinned.sections]);
    expect(archivedIn([{ ops: r.applied, rolled: r.rolled }], r.brain).map((i) => i.text)).toEqual(["one more"]);
    expect(archivedIn([{ ops: u.applied }, { ops: r.applied, rolled: r.rolled }], u.brain)).toEqual([]);
  });

  test("restore at the cap rolls another note, and the result can be written", () => {
    const b = fill(emptyBrain(), "risks", 15);
    const gone = applyOps(b, [{ op: "remove", id: "b1" }], owner);
    const later = applyOps(gone.brain, [add("risks", "came later")], owner).brain;
    const r = applyOps(later, gone.inverse, owner);
    expect(r.rolled.map((i) => i.id)).toEqual(["b2"]);
    expect(r.brain.sections.risks.map((i) => i.id)).toContain("b1");
    expect(brainProblems(r.brain)).toEqual([]);
    expect(applyOps(r.brain, r.inverse, owner).brain.sections).toEqual(later.sections);
  });

  test("long notes split at sentences on add and update; repeats merge, but never into a note the same call drops", () => {
    const long = `${"a".repeat(200)} one. ${"b".repeat(200)} two. ${"c".repeat(700)}`;
    const a = applyOps(emptyBrain(), [add("state", long)], model).brain;
    expect(a.sections.state[0]!.text).toBe(`${"a".repeat(200)} one.`);
    expect(a.sections.state.map((i) => i.text).join("").replace(/ /g, "")).toBe(long.replace(/ /g, ""));
    const s = applyOps(emptyBrain(), [add("state", "short"), add("state", "Short!")], model).brain;
    expect(s.sections.state).toHaveLength(1);
    const u = applyOps(s, [{ op: "update", id: "b1", text: long }], owner);
    expect(u.brain.sections.state).toHaveLength(5);
    expect(applyOps(u.brain, u.inverse, owner).brain.sections).toEqual(s.sections);
    expect(applyOps(s, [add("state", "Short."), { op: "remove", id: "b1" }], model).brain.sections.state.map((i) => i.text)).toEqual(["Short."]);
    expect(applyOps(emptyBrain(), [add("state", `${long} password: hunter2hunter2`)], owner).rejected[0]!.reason).toBe("text looks like a secret");
    expect(nearDuplicate("Never push to the main branch before all tests pass", "Please push to the main branch before all tests pass")).toBe(false);
  });

  test("decisions cap 50 rolls the oldest unpinned one out", () => {
    let b = fill(emptyBrain(), "decisions", 50);
    b = applyOps(b, [{ op: "pin", id: "b1", pinned: true }], owner).brain;
    const r = applyOps(b, [add("decisions", "newest")], owner);
    expect(r.rolled.map((i) => i.id)).toEqual(["b2"]);
    expect(r.brain.sections.decisions.length).toBe(50);
    expect(r.brain.sections.decisions[0]!.id).toBe("b1");
    expect(r.brain.sections.decisions.at(-1)!.text).toBe("newest");
    expect(applyOps(r.brain, r.inverse, owner).brain.sections).toEqual(b.sections);
  });

  test("16 KiB file cap: older notes roll, goal and tasks stay; undo is exact", () => {
    const long = (i: number) => `${i} ${"y".repeat(BRAIN_CAPS.itemChars - 4)}`;
    const b = applyOps(emptyBrain(), [add("goal", "g"), add("tasks", "t"), ...Array.from({ length: 50 }, (_, i) => add("decisions", long(i)))], owner).brain;
    const r = applyOps(b, [add("risks", long(99))], owner);
    expect([r.rejected, r.rolled.every((i) => i.section === "decisions"), brainProblems(r.brain)]).toEqual([[], true, []]);
    expect(applyOps(r.brain, r.inverse, owner).brain.sections).toEqual(b.sections);
  });

  test("done applies to tasks only", () => {
    const b = applyOps(emptyBrain(), [add("tasks", "t"), add("state", "s")], model).brain;
    expect(applyOps(b, [{ op: "done", id: "b2" }], model).rejected[0]!.reason).toBe("done applies to tasks only");
    expect(applyOps(b, [{ op: "done", id: "b1" }], model).brain.sections.tasks).toEqual([]);
  });

  test("the inverse undoes a mixed batch", () => {
    let b = applyOps(emptyBrain(), [add("goal", "g"), add("tasks", "t1"), add("tasks", "t2")], owner).brain;
    const r = applyOps(b, [{ op: "update", id: "b1", text: "g2" }, { op: "done", id: "b2" }, add("risks", "r"), { op: "remove", id: "b3" }], owner);
    expect(r.applied.length).toBe(4);
    const back = applyOps(r.brain, r.inverse, owner);
    expect(back.rejected).toEqual([]);
    expect(back.brain.sections).toEqual(b.sections);
    expect(back.brain.seq).toBe(4); // ids are never reused after undo
  });
});

describe("store", () => {
  const home = useTempHome();

  test("keys are validated against traversal", () => {
    expect(() => checkBrainKey("../etc")).toThrow(CliError);
    expect(() => brainDir("a/b")).toThrow(CliError);
    expect(brainDir(KEY)).toBe(join(home.app, "brain", KEY));
    expect(brainQueueFile()).toBe(join(home.app, "brain", "queue.jsonl"));
  });

  test("missing brain reads empty with default meta", () => {
    const v = readBrain(KEY);
    expect(v.sections.goal).toEqual([]);
    expect(v.updatedAt).toBeNull();
    expect(v.meta).toEqual({ version: 1, offsets: {}, costWeek: { weekStart: weekStartOf(new Date()), usd: 0 } });
    expect(existsSync(brainRoot())).toBe(false);
    expect(weekStartOf(new Date("2026-11-28T10:00:00Z"))).toBe("2026-11-23");
  });

  test("write is atomic, private and etag-checked", () => {
    const v = readBrain(KEY);
    const next = applyOps(v, [add("goal", "ship it")], owner).brain;
    const w = writeBrain(KEY, next, v.etag);
    expect(w.sections.goal[0]!.text).toBe("ship it");
    expect(w.etag).not.toBe(v.etag);
    expect(statSync(brainRoot()).mode & 0o777).toBe(0o700);
    expect(statSync(brainDir(KEY)).mode & 0o777).toBe(0o700);
    expect(statSync(brainFile(KEY)).mode & 0o777).toBe(0o600);
    expect(readdirSync(brainDir(KEY))).toEqual(["brain.md"]); // no tmp left behind
    let err: unknown;
    try {
      writeBrain(KEY, next, v.etag);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(412);
    expect((err as CliError).reason).toBe("conflict");
    writeFileSync(brainFile(KEY), `${readFileSync(brainFile(KEY), "utf8")}\n`); // hand edit changes the etag
    expect(() => writeBrain(KEY, next, w.etag)).toThrow("changed since it was read");
  });

  test("write rejects a brain over its caps", () => {
    const b = fill(emptyBrain(), "risks", 15);
    b.sections.risks.push({ id: "b99", text: "16th", src: "owner", at: NOW });
    expect(() => writeBrain(KEY, b, readBrain(KEY).etag)).toThrow("over its limits");
  });

  test("history is newest first, skips torn lines, honors limit", () => {
    for (const ts of ["t1", "t2", "t3"]) appendHistory(KEY, { ts, source: "checkpoint", ops: [] });
    writeFileSync(join(brainDir(KEY), "history.jsonl"), `${readFileSync(join(brainDir(KEY), "history.jsonl"), "utf8")}{"ts":"tor`);
    expect(readHistory(KEY).map((l) => l.ts)).toEqual(["t3", "t2", "t1"]);
    expect(readHistory(KEY, 2).map((l) => l.ts)).toEqual(["t3", "t2"]);
    expect(statSync(join(brainDir(KEY), "history.jsonl")).mode & 0o777).toBe(0o600);
  });

  test("undo applies the inverse as owner and can itself be undone", () => {
    const v0 = readBrain(KEY);
    const base = applyOps(v0, [add("tasks", "keep me")], owner);
    const v1 = writeBrain(KEY, base.brain, v0.etag);
    const r = applyOps(v1, [{ op: "done", id: "b1" }, add("state", "new state")], model);
    writeBrain(KEY, r.brain, v1.etag);
    appendHistory(KEY, { ts: "T1", source: "checkpoint", ops: r.applied, inverse: r.inverse });
    const undone = undo(KEY, "T1");
    expect(undone.sections).toEqual(v1.sections);
    const restore = readHistory(KEY, 1)[0]!;
    expect(restore.source).toBe("restore");
    expect(restore.undoes).toBe("T1");
    expect(undo(KEY, restore.ts, new Date("2030-01-01T00:00:00Z")).sections.state[0]!.text).toBe("new state");
    expect(() => undo(KEY, "nope")).toThrow("no brain history entry");
  });

  test("meta round trips; listBrains reports cwd and counts", () => {
    writeMeta(KEY, { version: 1, cwd: "/Users/bip/proj", offsets: { s1: 12 }, costWeek: { weekStart: "2026-11-23", usd: 0.06 } });
    expect(readMeta(KEY).offsets).toEqual({ s1: 12 });
    expect(statSync(join(brainDir(KEY), "meta.json")).mode & 0o777).toBe(0o600);
    expect(listBrains()).toEqual([]); // meta alone is not a brain
    const v = readBrain(KEY);
    writeBrain(KEY, applyOps(v, [add("goal", "g"), add("tasks", "t")], owner).brain, v.etag);
    const [row] = listBrains();
    expect(row!.key).toBe(KEY);
    expect(row!.cwd).toBe("/Users/bip/proj");
    expect(row!.counts.goal).toBe(1);
    expect(row!.counts.tasks).toBe(1);
  });

  test("broken meta throws instead of resetting", () => {
    writeMeta(KEY, readMeta(KEY));
    writeFileSync(join(brainDir(KEY), "meta.json"), "{nope");
    expect(() => readMeta(KEY)).toThrow("invalid brain meta JSON");
  });
});
