import { describe, expect, test } from "bun:test";

// Browser QA of the chat-image storage features (branch feature/storage, run 2026-12-15). Each test pins one bug the browser run showed.

describe("storage QA: bugs the browser run showed", () => {
  test("the Undo toast can show above a modal dialog: the toast region is a top-layer popover", async () => {
    // Browser (width < ~1500 px, where Files lives in the activity drawer, a modal <dialog>): "Deleted 1 image. Undo" is in the DOM
    // but painted under the dialog, and closing the drawer unmounts the card that owns it. The region is a plain fixed div (z-50),
    // which a modal dialog's top layer always covers.
    const src = await Bun.file(new URL("../src/web/components/toaster.tsx", import.meta.url)).text();
    expect(src).toMatch(/popover/);
  });
});
