import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocateLink } from "../src/web/components/chat.images.tsx";

// Browser QA of the chat-image storage features (branch feature/storage, run 2026-12-15). Each test pins one bug the browser run showed.

const SID = "4b0cf840-1111-4222-8333-000000000006"; // test-only session id

describe("storage QA: bugs the browser run showed", () => {
  test("Locate its chat, offered after Restore, opens the chat in Workspace, not the Sessions analytics page", () => {
    // Browser: trashed image placeholder -> Restore -> "Locate its chat" opens #/sessions/<id> (cost and token tables, no image, no chat).
    const html = renderToStaticMarkup(<LocateLink session={SID} />);
    expect(html).toContain("#/workspace");
    expect(html).not.toContain("#/sessions/");
  });

  test("the Undo toast can show above a modal dialog: the toast region is a top-layer popover", async () => {
    // Browser (width < ~1500 px, where Files lives in the activity drawer, a modal <dialog>): "Deleted 1 image. Undo" is in the DOM
    // but painted under the dialog, and closing the drawer unmounts the card that owns it. The region is a plain fixed div (z-50),
    // which a modal dialog's top layer always covers.
    const src = await Bun.file(new URL("../src/web/components/toaster.tsx", import.meta.url)).text();
    expect(src).toMatch(/popover/);
  });
});
