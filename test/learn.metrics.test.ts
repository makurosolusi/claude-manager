import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { HYGIENE_SESSION } from "../src/brain/brain.hygiene.ts";
import { learnFile, type LearnCaptured } from "../src/brain/brain.learn.owner.ts";
import { addNote } from "../src/brain/brain.memory.ts";
import { BRAIN_BUDGET } from "../src/brain/brain.memory.types.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { learningStats } from "../src/learn/learn.metrics.ts";
import { writeLessons } from "../src/lessons/lessons.store.ts";
import type { Lesson } from "../src/lessons/lessons.types.ts";
import { learningModule, LEARNING_PATH } from "../src/server/learn.api.ts";
import { appendTrack } from "../src/verify/verify.track.ts";
import type { TrackLine } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only fixtures: a fixed clock, a made-up project key, and dates counted back from it
const NOW = new Date("2026-12-19T12:00:00.000Z");
const KEY = "-work-shopfront";
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 3600_000).toISOString();

const captured = (at: string, repeats: number, over: Partial<LearnCaptured> = {}): LearnCaptured =>
  ({ ref: `inbox#${repeats}${at.slice(8, 10)}`, key: KEY, scope: "project", id: "b1", clause: "Never push on Friday.", at, repeats, ...over });
function writeLearn(items: LearnCaptured[]): void {
  mkdirSync(dirname(learnFile()), { recursive: true });
  writeFileSync(learnFile(), JSON.stringify({ v: 1, cursor: 0, captured: items, pending: [] }), { mode: 0o600 });
}
const lesson = (id: string, over: Partial<Lesson> & { injectedAt?: string; hitsAfter?: number } = {}): Lesson =>
  ({ id, role: "coder", kind: "claim", text: "Run the tests you name.", dedupe: id, hits: 2, firstAt: daysAgo(5), lastAt: daysAgo(1), src: [], injected: 3, ...over });
const track = (rid: string, at: string, outcome: TrackLine["outcome"], source: TrackLine["source"] = "claims"): TrackLine =>
  ({ at, role: "coder", model: "claude-sonnet-4", rid, briefHash: "h", outcome, source });

describe("learningStats", () => {
  test("an empty home reports zeros, and null for what nothing has reported yet", () => {
    expect(learningStats(NOW)).toEqual({
      at: NOW.toISOString(),
      owner: { captured: 0, repeats: 0, repeatsPrev: 0, activeGlobal: 0, waiting: 0 },
      lessons: { active: 0, injected: 0, hitsAfter: null, recurRate: null },
      workers: { acc: null, accPrev: null, n: 0 },
      brain: { live: 0, injectedChars: null, budgetChars: null, archived: 0, merged14d: 0 },
    });
  });

  test("owner captures count per 14-day window; a global one counts as active once it is in the global notes", async () => {
    const g = await addNote({ scope: "global", text: "Answer the owner in short Indonesian.", actor: "owner", now: NOW });
    writeLearn([
      captured(daysAgo(2), 1),
      captured(daysAgo(3), 2),
      captured(daysAgo(4), 1, { scope: "global", id: g.item.id }),
      captured(daysAgo(20), 3),
      captured(daysAgo(20), 2),
      captured(daysAgo(40), 4),
    ]);
    expect(learningStats(NOW).owner).toEqual({ captured: 3, repeats: 1, repeatsPrev: 2, activeGlobal: 1, waiting: 0 });
  });

  test("lessons: given counts add up; hitsAfter and the recur rate only from lessons that report them", () => {
    writeLessons("-work-a", { v: 1, items: [lesson("l1", { injectedAt: daysAgo(3), hitsAfter: 1 }), lesson("l2", { injectedAt: daysAgo(3), hitsAfter: 0 })], cursor: { track: 0 } });
    writeLessons("-work-b", { v: 1, items: [lesson("l3"), lesson("l4", { lastAt: daysAgo(100) })], cursor: { track: 0 } });
    expect(learningStats(NOW).lessons).toEqual({ active: 3, injected: 9, hitsAfter: 1, recurRate: 0.5 });
  });

  test("workers: a report is wrong if any check found it wrong; status and format lines don't count", () => {
    for (const t of [
      track("r1", daysAgo(1), "ok"), track("r2", daysAgo(2), "wrong"), track("r2", daysAgo(1), "ok", "review"),
      track("r3", daysAgo(1), "wrong", "status"), track("r6", daysAgo(1), "format"),
      track("r4", daysAgo(16), "ok"), track("r5", daysAgo(20), "ok"), track("r7", daysAgo(30), "wrong"),
    ]) appendTrack(t);
    expect(learningStats(NOW).workers).toEqual({ acc: 0.5, accPrev: 1, n: 2 });
  });

  test("memory: live notes, the newest project's startup use, the archive, and clean-ups in this window", async () => {
    for (const text of ["Deploys go through the release branch.", "The shop uses Postgres 16.", "Prices are stored in cents."]) {
      await addNote({ scope: "project", key: KEY, section: "conventions", text, actor: "owner", now: NOW });
    }
    const view = readBrain(KEY);
    const [gone, ...rest] = view.sections.conventions;
    writeBrain(KEY, { ...view, sections: { ...view.sections, conventions: rest } }, view.etag,
      { ts: daysAgo(1), source: "brain-update", session: HYGIENE_SESSION, trigger: "hygiene", ops: [{ op: "remove", id: gone!.id }], rolled: [{ ...gone!, section: "conventions" }] });
    const b = learningStats(NOW).brain;
    expect(b).toMatchObject({ live: 2, budgetChars: BRAIN_BUDGET.global + BRAIN_BUDGET.project, archived: 1, merged14d: 1 });
    expect(b.injectedChars).toBeGreaterThan(0);
    expect(b.injectedChars!).toBeLessThan(b.budgetChars!);
  });
});

describe("GET /api/learning", () => {
  test("is a read-only exact route that answers the stats", async () => {
    expect(learningModule.matches(LEARNING_PATH)).toBe(true);
    expect(learningModule.matches(`${LEARNING_PATH}/x`)).toBe(false);
    expect(learningModule.isWrite("POST", LEARNING_PATH)).toBe(false);
    const res = await learningModule.read(null as never, new URL(`http://localhost${LEARNING_PATH}`));
    expect(res?.status).toBe(200);
    expect(await res!.json()).toMatchObject({ owner: { captured: 0 }, workers: { acc: null } });
  });
});
