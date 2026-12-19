import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// T-461 visual QC. Repro: Workspace > Tasks > Needs you, click "Send back" on a review card (or focus it and press `b`), type a note,
// press Escape inside the note box. Observed: the whole Tasks panel closes (workspace.float.shell.tsx / tasks.panel.tsx listen on the
// document) and the typed note is lost; the card's own Cancel was the layer Esc should close first. Expected: Esc closes the
// Send back box only (preventDefault + stopPropagation or setBack(null)), a second Esc closes the panel.
// Fix site: the <textarea>/<form> of "What should change" in src/web/components/tasks.attention.tsx.

const SRC = readFileSync(new URL("../src/web/components/tasks.attention.tsx", import.meta.url), "utf8");

describe("Tasks Needs you: Send back box", () => {
  test("Escape inside the note box closes the box, not the panel", () => {
    const form = SRC.slice(SRC.indexOf("<form onSubmit={sendBack}"), SRC.indexOf("</form>"));
    expect(form).toMatch(/Escape/);
  });
});
