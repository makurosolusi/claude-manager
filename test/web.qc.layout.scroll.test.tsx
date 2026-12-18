import { expect, test } from "bun:test";
import { SESSION_FRAME } from "@/components/manager.session.view.tsx";

// T-407: the window scrolls (app.tsx) and `sr-only` is position:absolute. An absolute element is only clipped by an overflow
// box that is, or sits inside, its containing block, so a scroll box that is not positioned lets a visually hidden label below
// its fold stretch the whole document: a blank band under the shell. Source checks: class strings asserted directly.
const read = (f: string) => Bun.file(new URL(`../src/web/components/${f}`, import.meta.url)).text();

test("the manager session frame is positioned from 1024px, so its overflow-hidden clips sr-only text of the scrolled panel", () => {
  const classes = SESSION_FRAME.split(/\s+/);
  expect(classes).toContain("lg:overflow-hidden");
  expect(classes).toContain("lg:relative");
  expect(classes).not.toContain("lg:static");
});

test("the sidebar nav scroller is positioned, so the rail's sr-only group headings cannot leave it", async () => {
  const scroller = (await read("shell.sidebar.tsx")).match(/<ScrollFade axis="y" [^>]*>/)?.[0] ?? "";
  expect(scroller).toMatch(/className="[^"]*\brelative\b/);
});
