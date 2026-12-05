import { expect, test } from "bun:test";
import { shardOf } from "../scripts/test.shard.ts";

test("shards cover every file exactly once, round-robin", () => {
  const files = Array.from({ length: 11 }, (_, i) => `test/f${String(i).padStart(2, "0")}.test.ts`);
  const parts = [1, 2, 3, 4].map((s) => shardOf(files, s, 4));
  expect(parts.flat().sort()).toEqual(files);
  expect(parts.map((p) => p.length)).toEqual([3, 3, 3, 2]);
  expect(parts[0]).toEqual(["test/f00.test.ts", "test/f04.test.ts", "test/f08.test.ts"]);
});
