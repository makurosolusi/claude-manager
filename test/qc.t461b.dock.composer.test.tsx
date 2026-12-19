import { describe, expect, test } from "bun:test";

// T-461 batch 2 visual QC. Repro: 390 px wide, Workspace > Show activity (Overview drawer) > Manager chats > open a thread.
// The "Post as Owner" textarea measures 42 px tall (rows=2, text-xs, py-1); every other control in the drawer is >= 44 px
// (the Post as Owner button has max-sm:h-11). Expected: the textarea is at least 44 px tall under sm (max-sm:min-h-11).
// This fails on purpose until workspace.dock.threads.tsx gives the textarea a 44 px floor.

describe("Overview > Manager chats > Post as Owner at 390 px", () => {
  test("the textarea has a 44 px minimum height under sm", async () => {
    const src = await Bun.file(new URL("../src/web/components/workspace.dock.threads.tsx", import.meta.url)).text();
    const tag = src.match(/<textarea aria-label="Post as Owner"[\s\S]*?\/>/)?.[0] ?? "";
    expect(tag).not.toBe("");
    expect(tag).toMatch(/max-sm:min-h-11|max-sm:h-11/);
  });
});
