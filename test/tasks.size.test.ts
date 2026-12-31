import { expect, test } from "bun:test";
import { sizeOf, sizeWords, spansOf } from "../src/tasks/tasks.size.ts";

test("the larger of planned and worked decides; unsaid is medium until the work says hard", () => {
  expect([[30, 0], [31, 0], [120, 0], [121, 0], [15, 40], [15, 130], [200, 5]].map(([p, w]) => sizeOf(p!, w!)))
    .toEqual(["light", "medium", "medium", "hard", "medium", "hard", "hard"]);
  expect([0, 30, 120, 121].map((w) => sizeOf(null, w))).toEqual(["medium", "medium", "medium", "hard"]);
});

test("the size in plain words", () => {
  const words = (planned: number | null, worked: number) => sizeWords({ size: sizeOf(planned, worked), planned, worked });
  expect(words(15, 0)).toBe("light, ~15 min");
  expect(words(45, 300)).toBe("hard, ~45 min planned, 5 h worked");
  expect(words(null, 20)).toBe("");
  expect(words(null, 300)).toBe("hard, 5 h worked");
});

test("a run still going counts until now; the days before a resume are no work", () => {
  expect(spansOf({ startedAt: 10, endedAt: null, resumedAt: null, firstEnd: null }, 50)).toEqual([{ startedAt: 10, endedAt: 50 }]);
  expect(spansOf({ startedAt: 10, endedAt: null, resumedAt: 90, firstEnd: 20 }, 95)).toEqual([{ startedAt: 10, endedAt: 20 }, { startedAt: 90, endedAt: 95 }]);
  // Resumed before the ends of a run were kept: only the time since the resume is known.
  expect(spansOf({ startedAt: 10, endedAt: 99, resumedAt: 90, firstEnd: null }, 200)).toEqual([{ startedAt: 90, endedAt: 99 }]);
});
