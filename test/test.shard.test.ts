import { expect, test } from "bun:test";
import { allTests, asFile, shardOf } from "../scripts/test.shard.ts";

test("shards cover every file exactly once, round-robin", () => {
  const files = Array.from({ length: 11 }, (_, i) => `test/f${String(i).padStart(2, "0")}.test.ts`);
  const parts = [1, 2, 3, 4].map((s) => shardOf(files, s, 4));
  expect(parts.flat().sort()).toEqual(files);
  expect(parts.map((p) => p.length)).toEqual([3, 3, 3, 2]);
  expect(parts[0]).toEqual(["test/f00.test.ts", "test/f04.test.ts", "test/f08.test.ts"]);
});

test("the real suite: every test file is in exactly one of the 4 shards, as a ./ file path", async () => {
  const files = await allTests();
  expect(files.length).toBeGreaterThan(400);
  expect(files.every((f) => f.startsWith("./test/") && !f.includes("\\"))).toBe(true);
  const placed = [1, 2, 3, 4].flatMap((s) => shardOf(files, s, 4));
  expect(placed.length).toBe(files.length);
  expect(new Set(placed).size).toBe(files.length);
  expect([asFile("test/a.test.ts"), asFile("./test/a.test.ts")]).toEqual(["./test/a.test.ts", "./test/a.test.ts"]);
});
