import { expect, test } from "bun:test";

// QC batch 7b (main cdbaaef5), measured in a real browser on an isolated dashboard. Layout cannot be measured in bun test, so
// each test pins the markup behind a measured failure. These fail on purpose until the markup is fixed.
const read = (p: string) => Bun.file(p).text();

// FAIL Workspace > Tasks (default tab, "Needs you" strip) at 390 and 280 px: with a 150-character unbroken task title the card
// list is 858 px wide in a 366 px (256 px) container (ul.grid scrollWidth 858 vs clientWidth 366; every li right edge at 870).
// The strip has been a one-column list, not a grid, since df6d99b2: the list and each card need min-w-0, and the title
// must wrap anywhere.
test("the Needs you strip list cannot be widened by a long unbroken task title", async () => {
  const src = await read("src/web/components/tasks.attention.tsx");
  const list = /<ul className="([^"]*)">/.exec(src)?.[1] ?? "";
  expect(list).toMatch(/\bflex-col\b/);
  expect(list).toMatch(/\bmin-w-0\b/);
  expect(src).toMatch(/<p className="min-w-0 \[overflow-wrap:anywhere\][^"]*">\s*<span[^\n]*\n\s*<a href=\{href\}/);
});

test("a Needs you card has min-w-0 so its title cannot push the card past the strip", async () => {
  const src = await read("src/web/components/tasks.attention.tsx");
  const li = /<li tabIndex=[\s\S]*?className="([^"]*)">/.exec(src)?.[1] ?? "";
  expect(li).not.toBe("");
  expect(li).toMatch(/min-w-0/);
});

test("Tasks toolbar segments are at least 44 px wide on touch", async () => {
  const src = await read("src/web/components/tasks.toolbar.tsx");
  expect(/const seg = [^\n]*/.exec(src)?.[0]).toMatch(/max-sm:min-w-11/);
});

test("the Workspace header's buttons never shrink or scroll, so More is whole at 280 px; the title gives way", async () => {
  const src = await read("src/web/components/workspace.frame.tsx");
  expect(/<header className="([^"]*)"/.exec(src)?.[1]).not.toMatch(/overflow-/);
  expect(src).toMatch(/<div className="flex min-w-0 flex-1 [^"]*overflow-hidden">/);
  expect(await read("src/web/components/workspace.header.more.tsx")).toMatch(/<div className="relative flex flex-none /);
});
