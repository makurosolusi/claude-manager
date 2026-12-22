import { expect, test } from "bun:test";

// QC batch 7b (main cdbaaef5), measured in a real browser on an isolated dashboard. Layout cannot be measured in bun test, so
// each test pins the markup behind a measured failure. These fail on purpose until the markup is fixed.
const read = (p: string) => Bun.file(p).text();

// FAIL Workspace > Tasks (default tab, "Needs you" strip) at 390 and 280 px: with a 150-character unbroken task title the card
// list is 858 px wide in a 366 px (256 px) container (ul.grid scrollWidth 858 vs clientWidth 366; every li right edge at 870).
// The grid has one implicit auto track, whose minimum is the title's min-content; it needs minmax(0, 1fr) (grid-cols-1 in
// Tailwind 4) or min-w-0 on the items, plus break-words/anywhere on the link.
test("the Needs you strip grid cannot be widened by a long unbroken task title", async () => {
  const src = await read("src/web/components/tasks.attention.tsx");
  const grid = /<ul className="(grid gap-2[^"]*)">/.exec(src)?.[1] ?? "";
  expect(grid).not.toBe("");
  expect(grid).toMatch(/grid-cols-1|grid-cols-\[minmax\(0,1fr\)\]|\*:min-w-0/);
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

test("the Workspace header icon zone scrolls inside the header so nothing is clipped at 280 px", async () => {
  const src = await read("src/web/components/workspace.frame.tsx");
  const header = /<header className="([^"]*)"/.exec(src)?.[1] ?? "";
  expect(header).toMatch(/minmax\(0,auto\)/);
  expect(header).not.toMatch(/overflow-hidden/);
  expect(src).toMatch(/<ScrollFade\b[^>]*>[\s\S]*data-header-group="layout"[\s\S]*<\/ScrollFade>/);
  expect(await read("src/web/components/ui/scroll.fade.tsx")).toMatch(/min-w-0[^`]*overflow-x-auto/);
});
