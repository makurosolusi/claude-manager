import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { annotate } from "../src/brain/brain.context.ts";
import { summaryFor } from "../src/brain/brain.inject.ts";
import type { MemoryItem } from "../src/brain/brain.memory.types.ts";
import { isOwnerPending, pendingTag, taskRefs } from "../src/brain/brain.pending.ts";
import { applyOps } from "../src/brain/brain.ops.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { capsule } from "../src/policy/resume.capsule.ts";
import { OPEN_PER_KEY, openSnapshotPath, type OpenTask } from "../src/tasks/tasks.open.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const KEY = "pending-proj";
const AT = "2026-12-09T08:00:00.000Z";
const NOW = Date.parse("2026-12-18T08:00:00.000Z");

const item = (id: string, text: string): MemoryItem => ({ id, text, scope: "project", pinned: false, createdAt: AT, source: { by: "owner", at: AT }, uses: 0 }) as MemoryItem;
const open = (id: number): OpenTask => ({ id, title: `task ${id}`, status: "in_progress", priority: 2 });
function snapshot(projects: Record<string, OpenTask[]>): void {
  mkdirSync(dirname(openSnapshotPath()), { recursive: true });
  writeFileSync(openSnapshotPath(), JSON.stringify({ v: 1, managers: {}, projects }));
}
const scope = () => ({ key: KEY, cwd: mkdtempSync(join(tmpdir(), "pending-cwd-")) });

describe("pending detection", () => {
  test("matches owner decision/answer/yes/review, awaiting owner, needs owner and a leading Owner:", () => {
    for (const t of ["Owner decision needed on pricing", "waiting for the owner to review", "Pending owner yes", "Awaiting owner", "needs owner", "Owner: unarchive the market agent"]) expect(isOwnerPending(t)).toBe(true);
    for (const t of ["the owner likes tests", "ship the brain", "ownership of the module"]) expect(isOwnerPending(t)).toBe(false);
  });

  test("the tag carries the date, not an age, and only pending notes get one", () => {
    expect(pendingTag("Owner: unarchive it", AT)).toBe(" (owner-pending since 2026-12-09: re-check live state before asking)");
    expect(pendingTag("write tests", AT)).toBe("");
    expect(pendingTag("Owner: x", "garbage")).toBe(" (owner-pending: re-check live state before asking)");
  });

  test("taskRefs lists each T-id once", () => {
    expect(taskRefs("T-14 and T-9, again T-14; not T-x or AT-5")).toEqual(["T-14", "T-9"]);
  });
});

describe("closed task refs", () => {
  test("a pending note naming a task missing from the open list is flagged closed", () => {
    snapshot({ [KEY]: [open(9)] });
    const [a, b, c] = annotate([item("b1", "Owner decision on T-14"), item("b2", "Owner decision on T-9"), item("b3", "plain note about T-14")], scope());
    expect(a!.closed).toEqual(["T-14"]);
    expect(b!.closed).toBeUndefined();
    expect(c!.closed).toBeUndefined(); // not waiting on the owner
  });

  test("no flag without a snapshot or when the open list is cut short", () => {
    expect(annotate([item("b1", "Owner decision on T-14")], scope())[0]!.closed).toBeUndefined();
    snapshot({ [KEY]: Array.from({ length: OPEN_PER_KEY }, (_, i) => open(100 + i)) });
    expect(annotate([item("b1", "Owner decision on T-14")], scope())[0]!.closed).toBeUndefined();
    rmSync(openSnapshotPath(), { force: true });
  });
});

describe("surfacing", () => {
  const brain = () => applyOps(emptyBrain(), [{ op: "add", section: "tasks", text: "Owner decision: unarchive the market agent (T-14)" }], { source: "owner", now: AT }).brain;

  test("the session summary tags an old pending note with its date", () => {
    const s = summaryFor(brain(), { source: "startup", path: "/p/brain.md", global: null, now: NOW });
    expect(s).toContain("unarchive the market agent (T-14) (owner-pending since 2026-12-09: re-check live state before asking)");
  });

  test("the resume capsule tags it too", () => {
    const out = capsule(brain(), new Map(), NOW);
    expect(out).toContain("(owner-pending since 2026-12-09: re-check live state before asking)");
  });
});
