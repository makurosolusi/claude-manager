import { expect, test } from "bun:test";

// The sidebar and drawer are viewport-tall columns: only the nav may scroll, header and footer stay pinned.
// Source checks: rendering NavGroups needs a browser `location` (nav badges), so the class strings are asserted directly.
const read = (f: string) => Bun.file(new URL(`../src/web/components/${f}`, import.meta.url)).text();

test("the nav list scrolls on its own inside the fixed-height column", async () => {
  // The scroller is the ScrollFade around the nav (it adds overflow-y-auto and the edge fade, ui/scroll.fade.tsx).
  const scroller = (await read("shell.sidebar.tsx")).match(/<ScrollFade axis="y" [^>]*>/)?.[0] ?? "";
  for (const cls of ["min-h-0", "flex-1"]) expect(scroller).toContain(cls);
  expect(await read("ui/scroll.fade.tsx")).toContain("overflow-y-auto");
});

test("the drawer wrapper does not scroll, so its header and footer stay pinned", async () => {
  expect(await read("shell.drawer.tsx")).toContain('"flex h-full flex-col overflow-hidden"');
});

test("the desktop sidebar is exactly one dynamic viewport tall", async () => {
  // Less the status bar along the bottom of wide windows (status.bar.css; 0px while there is none).
  expect(await read("shell.sidebar.tsx")).toMatch(/<aside className=\{cn\(["`]sticky top-0 [^"`]* h-\[calc\(100dvh-var\(--status-bar\)\)\] /);
});
