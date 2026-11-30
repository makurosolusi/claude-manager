import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OnDialogBody, OutsideSaved } from "../src/web/components/agent.outside.tsx";
import { CellWriteFeedback } from "../src/web/components/policy.cell.notice.tsx";
import { SavedNotice } from "../src/web/components/policy.authority.tsx";
import { canUndo, CHANGED_ELSEWHERE, writeTag } from "../src/web/lib/etag.pin.ts";

const pin = { etag: "B", page: "A" }; // saved from a page at A, the save returned B
const noop = () => {};
const html = renderToStaticMarkup;

test("Undo stays while the page shows the save or has not refetched, and goes on a newer change", () => {
  expect([canUndo(pin, "A"), canUndo(pin, "B"), canUndo(pin, "C"), canUndo(null, "A")]).toEqual([true, true, false, false]);
});

test("a new change carries the save's etag until the page refetches, then the page's", () => {
  expect([writeTag(null, "A"), writeTag(pin, "A"), writeTag(pin, "B"), writeTag(pin, "C")]).toEqual(["A", "B", "B", "C"]);
});

test("an open On dialog: unchanged across its own page's refetch, stale on any other etag", () => {
  const opened = writeTag(pin, "A"); // right after a save, before the refetch
  expect(opened === writeTag(pin, "B")).toBe(true);
  expect(opened === writeTag(pin, "C")).toBe(false);
});

test("a stale On dialog says changed elsewhere, reopen", () => {
  const body = (stale: boolean) => html(createElement(OnDialogBody, { stale, text: "", error: null, onText: noop }));
  expect(body(true)).toContain(CHANGED_ELSEWHERE);
  expect(body(false)).not.toContain(CHANGED_ELSEWHERE);
});

test("all three notices keep the text and drop Undo once a newer change arrived", () => {
  const outside = (undo: boolean) => html(createElement(OutsideSaved, { text: "Saved", canUndo: undo, busy: false, onUndo: noop, onClose: noop }));
  const authority = (undo: boolean) => html(createElement(SavedNotice, { undone: false, canUndo: undo, busy: false, onUndo: noop, onClose: noop }));
  const cell = (undo: boolean) => html(createElement(CellWriteFeedback, { w: { busy: false, saved: { row: "coder", cap: "shell", from: "ask", to: "deny", undone: false }, canUndo: undo, confirm: null, confirmed: noop, cancel: noop, undo: noop, close: noop } }));
  for (const show of [outside, authority, cell]) {
    expect(show(true)).toContain(">Undo</button>");
    expect(show(false)).toContain("Saved");
    expect(show(false)).not.toContain(">Undo</button>");
  }
});
