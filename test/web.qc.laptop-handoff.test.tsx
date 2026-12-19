import { expect, test } from "bun:test";

// QC T-124 (fix/laptop-handoff). The Tasks page body is a flex column that scrolls (overflow-y-auto). The board now has
// min-h-[max(20rem,75dvh)], so on a 1440x900 or 390x844 viewport the column overflows and every flex child without
// shrink-0 is squeezed: the Status filter strip (overflow-y-hidden, so min-height 0) collapses to 4px and the chips are
// cut to a sliver, unclickable. Seen in a browser at both widths, with the inbox open (2 messages) and folded (5).
test("the Status filter strip keeps its height when the 75dvh board overflows the page", async () => {
  const src = await Bun.file(new URL("../src/web/components/tasks.view.tsx", import.meta.url)).text();
  const line = src.split("\n").find((l) => l.includes("<ScrollFade") && l.includes("py-0.5"));
  expect(line).toBeDefined();
  expect(line).toContain("shrink-0");
});
