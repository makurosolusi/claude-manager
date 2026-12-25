import { test, expect } from "bun:test";

/** Tailwind's `*-span-*` sets the whole `grid-column` / `grid-row`, so it drops a `*-start-*` on the same axis, under any variant. */
const clashes = (source: string): string[] =>
  [...source.matchAll(/"[^"\n]*"/g)].map((m) => m[0]).filter((names) => ["col", "row"].some((axis) => new RegExp(`\\b${axis}-start-`).test(names) && new RegExp(`\\b${axis}-span-`).test(names)));

test("the check sees a span beside a start on the same axis, also across variants", () => {
  expect(clashes('"col-start-1 row-span-4 row-start-1 @[40rem]:row-span-2"')).toHaveLength(1);
  expect(clashes('"col-span-2 col-start-2 @[40rem]:col-span-1"')).toHaveLength(1);
  expect(clashes('"col-start-2 row-span-2"')).toHaveLength(0);
});

test.each(["smart.row.tsx", "smart.sections.tsx", "workspace.dock.work.row.tsx"])("%s places grid items with starts and ends only", async (file) => {
  expect(clashes(await Bun.file(new URL(`../src/web/components/${file}`, import.meta.url)).text())).toEqual([]);
});
