import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Browser run (phone width 390 px, Remotes page): the help tooltip is `w-max max-w-64` (256 px) and right-anchored to a small
// icon near the left edge, so its left side is cut off (measured left = -149, -76, -38 px for the Claude, Local port and
// Attended icons; -134 px in the Edit dialog). A static check because the project has no DOM test setup: the tooltip's width
// must be bounded by the viewport, not only by a fixed 16rem.
test("the help tooltip's width is capped by the viewport so it stays on screen at phone width", () => {
  const src = readFileSync(new URL("../src/web/components/ui/tooltip.tsx", import.meta.url), "utf8");
  const popup = src.split("\n").find((l) => l.includes("pointer-events-none")) ?? "";
  expect(popup).toContain("100vw");
  // The phone variant is viewport-anchored (fixed, both side insets), not right-anchored to the icon.
  expect(src).toMatch(/max-sm:fixed[^"]*max-sm:inset-x-4/);
});
