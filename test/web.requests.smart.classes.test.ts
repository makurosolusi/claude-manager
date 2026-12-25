import { test, expect } from "bun:test";

/** Tailwind's `*-span-*` sets the whole `grid-column` / `grid-row`, so it drops a `*-start-*` on the same axis, under any variant. */
const clashes = (source: string): string[] =>
  [...source.matchAll(/"[^"\n]*"/g)].map((m) => m[0]).filter((names) => ["col", "row"].some((axis) => new RegExp(`\\b${axis}-start-`).test(names) && new RegExp(`\\b${axis}-span-`).test(names)));

test("the check sees a span beside a start on the same axis, also across variants", () => {
  expect(clashes('"col-start-1 row-span-4 row-start-1 @[40rem]:row-span-2"')).toHaveLength(1);
  expect(clashes('"col-span-2 col-start-2 @[40rem]:col-span-1"')).toHaveLength(1);
  expect(clashes('"col-start-2 row-span-2"')).toHaveLength(0);
});

test("the one-line row starts only where the name has room, and the sentence runs under the fixed columns", async () => {
  const read = (file: string) => Bun.file(new URL(`../src/web/components/${file}`, import.meta.url)).text();
  const row = await read("smart.row.tsx");
  expect([...new Set([...row.matchAll(/@\[(\d+)rem\]/g)].map((m) => m[1]))]).toEqual(["54", "60"]);
  expect(row).toContain("@[54rem]:col-end-6 @[54rem]:row-start-2");
  // A row without progress gives that column no width; "asked" and the age stay fixed at the right.
  expect(row).toContain("grid-cols-[auto_minmax(0,1fr)_fit-content(6rem)_10rem_4.5rem]");
  // "Not right yet" follows the same two widths.
  expect(await read("requests.actions.tsx")).toContain("@[54rem]:hidden @[60rem]:inline-flex");
});

test.each(["smart.row.tsx", "smart.sections.tsx", "workspace.dock.work.row.tsx"])("%s places grid items with starts and ends only", async (file) => {
  expect(clashes(await Bun.file(new URL(`../src/web/components/${file}`, import.meta.url)).text())).toEqual([]);
});
