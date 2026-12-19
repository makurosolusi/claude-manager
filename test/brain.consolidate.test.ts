import { beforeEach, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONSOLIDATE_WEEK_USD, consolidateAll, consolidateOf, isoWeek, readConsolidateState } from "../src/brain/brain.consolidate.ts";
import { brainRoot, ensureBrainRoot } from "../src/brain/brain.paths.ts";
import { readBrain, readHistory, undo, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain, type BrainItem } from "../src/brain/brain.types.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const KEY = "consolidate-proj";
const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const T0 = "2026-12-01T00:00:00.000Z";
const DAY = 86_400_000;
const deps = (ops: unknown[], cost = 0.02) => {
  const calls: string[] = [];
  const run: OneshotRun = async (argv, o) => {
    calls.push(o.stdin);
    expect(argv).toContain("--max-budget-usd");
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("0.05");
    return { code: 0, stdout: JSON.stringify({ structured_output: { ops }, total_cost_usd: cost }), stderr: "" };
  };
  return { calls, deps: { run, model: "fake-basic", claudeBin: "claude" } };
};
const note = (n: number, text = `convention number ${n} about the build`, extra: Partial<BrainItem> = {}): BrainItem => ({ id: `b${n}`, text, src: "update", at: T0, ...extra });

/** A brain whose conventions section is at 11 of 15 (over 70%), with one owner and one pinned note, plus a decision. */
function seed(key = KEY): void {
  const b = emptyBrain();
  b.sections.conventions = [
    note(1, "Run bun test before pushing"),
    note(2, "Always run bun test before a push"),
    note(3, "Never push to main without review"),
    note(4, "Owner says keep it short", { src: "owner" }),
    note(5, "Pinned rule", { pinned: true }),
    ...Array.from({ length: 6 }, (_, i) => note(6 + i, `style rule ${String.fromCharCode(97 + i)} for code`)),
  ];
  b.sections.decisions = [note(20, "Use bun everywhere")];
  b.seq = 20;
  writeBrain(key, b, readBrain(key).etag);
}

beforeEach(() => rmSync(join(brainRoot(), "_consolidate.json"), { force: true }));

describe("brain consolidate", () => {
  test("a full section is merged through applyOps in one call; undo puts it back; not again within a week", async () => {
    seed();
    const f = deps([{ op: "update", id: "b1", text: "Run bun test before every push" }, { op: "remove", id: "b2" }]);
    expect(await consolidateOf(KEY, NOW, false, f.deps)).toEqual({ projects: 1, updated: 1, removed: 1, costUsd: 0.02 });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toContain("b1: Run bun test before pushing");
    expect(f.calls[0]).not.toContain("Owner says"); // owner, pinned and decision notes are never shown
    expect(f.calls[0]).not.toContain("Pinned rule");
    expect(f.calls[0]).not.toContain("Use bun everywhere");
    const conv = readBrain(KEY).sections.conventions;
    expect(conv.find((i) => i.id === "b1")?.text).toBe("Run bun test before every push");
    expect(conv.some((i) => i.id === "b2")).toBe(false);
    const line = readHistory(KEY, 1)[0]!;
    expect(line).toMatchObject({ source: "brain-update", session: "hygiene", trigger: "consolidate", cost_usd: 0.02 });
    expect(readConsolidateState(NOW)).toMatchObject({ week: isoWeek(NOW), spentUsd: 0.02, lastRun: { [KEY]: new Date(NOW).toISOString() } });
    expect(await consolidateOf(KEY, NOW + 6 * DAY, false, f.deps)).toMatchObject({ projects: 0 });
    expect(f.calls).toHaveLength(1);
    undo(KEY, line.ts);
    expect(readBrain(KEY).sections.conventions.find((i) => i.id === "b1")?.text).toBe("Run bun test before pushing");
    expect(readBrain(KEY).sections.conventions.some((i) => i.id === "b2")).toBe(true);
  });

  test("a merge that drops a hard word (a negation) is refused for the whole section", async () => {
    seed();
    const f = deps([{ op: "update", id: "b1", text: "Run bun test and push to main" }, { op: "remove", id: "b3" }]);
    expect(await consolidateOf(KEY, NOW, false, f.deps)).toEqual({ projects: 1, updated: 0, removed: 0, costUsd: 0.02 });
    expect(readBrain(KEY).sections.conventions).toHaveLength(11);
    expect(readConsolidateState(NOW).spentUsd).toBe(0.02); // the call still counts
  });

  test("only update and remove on shown ids are applied", async () => {
    seed();
    const f = deps([
      { op: "remove", id: "b4" }, // owner
      { op: "remove", id: "b5" }, // pinned
      { op: "remove", id: "b20" }, // decision
      { op: "done", id: "b6" },
      { op: "add", section: "conventions", text: "new" },
      { op: "remove", id: "b7" },
    ]);
    expect(await consolidateOf(KEY, NOW, false, f.deps)).toEqual({ projects: 1, updated: 0, removed: 1, costUsd: 0.02 });
    const b = readBrain(KEY);
    expect(b.sections.conventions.map((i) => i.id)).toEqual(["b1", "b2", "b3", "b4", "b5", "b6", "b8", "b9", "b10", "b11"]);
    expect(b.sections.decisions).toHaveLength(1);
  });

  test("the weekly spend cap stops calls; a new week starts at zero", async () => {
    seed();
    ensureBrainRoot();
    writeFileSync(join(brainRoot(), "_consolidate.json"), JSON.stringify({ lastRun: {}, week: isoWeek(NOW), spentUsd: CONSOLIDATE_WEEK_USD - 0.04 }));
    const f = deps([]);
    expect(await consolidateOf(KEY, NOW, false, f.deps)).toMatchObject({ projects: 0 });
    expect(f.calls).toHaveLength(0);
    expect(await consolidateOf(KEY, NOW + 7 * DAY, false, f.deps)).toMatchObject({ projects: 1 });
    expect(f.calls).toHaveLength(1);
  });

  test("at most five calls a week across projects, each counted at its cost", async () => {
    for (let i = 0; i < 7; i++) seed(`proj-${i}`);
    const f = deps([], 0.05);
    const r = await consolidateAll(NOW, false, f.deps);
    expect(f.calls).toHaveLength(5);
    expect(r.projects).toBe(5);
    expect(readConsolidateState(NOW).spentUsd).toBeCloseTo(0.25);
  });

  test("a section under 70% of its cap and a dry run make no call", async () => {
    const b = emptyBrain();
    b.sections.conventions = Array.from({ length: 10 }, (_, i) => note(i + 1, `rule ${i + 1}`));
    b.seq = 10;
    writeBrain("small", b, readBrain("small").etag);
    const f = deps([]);
    expect(await consolidateOf("small", NOW, false, f.deps)).toMatchObject({ projects: 0 });
    seed();
    expect(await consolidateOf(KEY, NOW, true, f.deps)).toMatchObject({ projects: 1 });
    expect(f.calls).toHaveLength(0);
    expect(readConsolidateState(NOW).spentUsd).toBe(0);
  });
});
