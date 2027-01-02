// T-2815: a voice note is a row above the message box, not a card over the chat.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { NoteSlot, NoteSlotContext } from "../src/web/components/note.slot.tsx";
import { VoiceNote } from "../src/web/components/voice.button.tsx";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const LONG = "The microphone heard nothing. ".repeat(20).trim();

describe("the voice note's place", () => {
  let restore: () => void;
  const roots: Root[] = [];
  beforeAll(() => { restore = installTinyDom(); });
  afterEach(() => { for (const r of roots.splice(0)) flushSync(() => r.unmount()); });
  afterAll(async () => { await Bun.sleep(20); restore(); });

  /** As the composer has it: what stands above, the note's row, then the box with the voice buttons in it. */
  function Box({ text }: { text: string }) {
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    const [note, setNote] = useState(true);
    return createElement("div", null, createElement("i", { id: "above" }), createElement(NoteSlot, { onElement: setSlot }),
      createElement("section", null, createElement(NoteSlotContext.Provider, { value: slot },
        note ? createElement(VoiceNote, { text, href: null, onDismiss: () => setNote(false) }) : null)));
  }
  const draw = (text: string) => {
    const host = tinyBox();
    const root = createRoot(host);
    roots.push(root);
    flushSync(() => root.render(createElement(Box, { text })));
    return host;
  };
  const slotOf = (host: HTMLElement) => /<DIV class="empty:hidden" data-note-slot="">(.*?)<\/><SECTION>/.exec(markupOf(host))![1]!;

  test("a note that is there when the box mounts ends up in the row, in the flow, and wraps", () => {
    const host = draw(LONG);
    const row = slotOf(host);
    for (const t of [LONG, 'role="status"', "mb-2 flex", "break-words", 'aria-label="Dismiss"']) expect(row).toContain(t);
    for (const t of ["absolute", "shadow", "data-above-box"]) expect(row).not.toContain(t);
    expect(markupOf(host)).toContain("<SECTION></>");
  });
  test("closed, the row is empty", () => {
    const host = draw("Heard nothing.");
    flushSync(() => press(host, "Dismiss"));
    expect(slotOf(host)).toBe("");
  });
  test("two boxes: each note stands in its own", () => {
    const [one, two] = [draw("First note."), draw("Second note.")];
    expect(slotOf(one)).toContain("First note.");
    expect(slotOf(one)).not.toContain("Second note.");
    expect(slotOf(two)).toContain("Second note.");
  });
  test("without a row the note hangs over its button, as before", () => {
    const html = renderToStaticMarkup(createElement(VoiceNote, { text: "Heard nothing.", href: null, onDismiss: () => {} }));
    for (const t of ['data-above-box=""', "absolute right-2 bottom-full"]) expect(html).toContain(t);
  });
});
