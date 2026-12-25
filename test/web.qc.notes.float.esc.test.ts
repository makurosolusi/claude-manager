import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// T-390 visual QC (T-403): in the floating Notes panel, open a note, press the back arrow ("All notes"), then Esc: nothing happens.
// Repro: Notes button, click a note, click "All notes", press Escape. document.activeElement is <body> (the focused button
// was unmounted by the view switch), and Esc is only handled by `onKeyDown` on the panel <section> (src/web/components/notes.float.tsx),
// which never sees a key typed on <body>. Same after clicking a list row. A fix listens for Escape on the document while the
// panel is open (or puts focus back on the panel after the view switch).

// T-563: Notes now uses the shared FloatPanel frame, whose Esc listener lives in workspace.float.shell.tsx.
const SRC = readFileSync(new URL("../src/web/components/workspace.float.shell.tsx", import.meta.url), "utf8");

test("the Notes panel is the shared FloatPanel frame", () => {
  expect(readFileSync(new URL("../src/web/components/notes.float.panel.tsx", import.meta.url), "utf8")).toMatch(/<FloatPanel\b/);
});

describe("Notes panel: Esc closes it even when focus fell to the page", () => {
  test("Escape is handled at document level, not only by the panel element", () => {
    const docLevel = /(document|window)\.addEventListener\(\s*"keydown"[\s\S]{0,400}Escape|Escape[\s\S]{0,400}(document|window)\.addEventListener\(\s*"keydown"/;
    const panelOnly = SRC.split("\n").filter((l) => /document|window/.test(l) && /Escape/.test(l));
    expect(docLevel.test(SRC) || panelOnly.length > 0).toBe(true);
  });
});
