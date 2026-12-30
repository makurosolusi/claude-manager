import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TranscriptItem } from "../src/web/components/manager.chat.list.tsx";
import { PickChip, PointingChip } from "../src/web/components/pointing.chip.tsx";
import { asksAboutScreen, getFocusPick, HOVER_HOLD_MS, holdFocus, onPointMode, setFocusPick, splitPointing, takeFocusLine, trackFocus } from "../src/web/lib/companion.focus.ts";
import { el, FakeDoc, type FakeEl } from "./web.drive.fake.ts";

// The owner points only when he means to: a selection or an Alt-click goes with any message; a click or a resting mouse only with
// spoken words that ask about the screen. What goes is shown as a chip before sending and in the sent bubble.

const g = globalThis as Record<string, unknown>;
const before = { Node: g.Node, location: g.location, getSelection: g.getSelection, document: g.document };
const save = el("BUTTON", {}, "Save");
const para = el("P", { "data-spot": "intro" }, "Spend this month");
let selected: { on: FakeEl; text: string } | null = null;
/** A private region the selection runs into, or null. */
let spans: FakeEl | null = null;
const docEvents = new EventTarget();
const doc = Object.assign(new FakeDoc(el("BODY").add(save, para)), {
  addEventListener: docEvents.addEventListener.bind(docEvents),
  removeEventListener: docEvents.removeEventListener.bind(docEvents),
}) as unknown as Document;
let stop = () => {};

beforeAll(() => {
  for (const e of [save, para]) Object.assign(e, { nodeType: 1, closest: () => null });
  g.Node = { ELEMENT_NODE: 1 };
  g.location = { hash: "#/x" };
  g.document = doc;
  g.getSelection = () => selected && {
    isCollapsed: false, rangeCount: 1, anchorNode: selected.on, focusNode: selected.on,
    containsNode: (n: unknown) => n === spans, toString: () => selected!.text, getRangeAt: () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, width: 0 }) }),
  };
});
afterAll(() => Object.assign(g, before));
beforeEach(() => { selected = null; setFocusPick(null); stop = trackFocus(doc); });
afterEach(() => { stop(); setFocusPick(null); });

function fire(type: string, target: FakeEl | null, extra: Record<string, unknown> = {}): void {
  const e = new Event(type);
  Object.defineProperties(e, Object.fromEntries(Object.entries({ target, ...extra }).map(([k, value]) => [k, { value }])));
  docEvents.dispatchEvent(e);
}
const select = (on: FakeEl, text: string) => { selected = { on, text }; fire("selectionchange", null); };
const restOn = async (on: FakeEl) => { fire("pointermove", on, { clientX: 1, clientY: 1 }); await Bun.sleep(HOVER_HOLD_MS + 10); };
const SAVE = 'button "Save" on /x (ref button:Save)';

test("a click or a resting mouse never goes with a typed message", async () => {
  fire("click", save);
  await restOn(save);
  expect(takeFocusLine("is this a bug here?", false)).toBeUndefined();
});

test("an Alt-click goes with the next message, once", () => {
  fire("click", save, { altKey: true });
  expect(takeFocusLine("fix it", false)).toBe(`Owner is pointing at: ${SAVE}`);
  expect(takeFocusLine("fix it", false)).toBeUndefined();
});

test("Alt shows what he points at; another key with it is a shortcut and ends that at once", () => {
  const modes: boolean[] = [];
  const off = onPointMode((m) => modes.push(m !== null));
  Object.assign(doc, { elementFromPoint: () => save });
  try {
    fire("keydown", null, { key: "Alt", repeat: false });
    expect(modes.at(-1)).toBe(true);
    fire("keydown", null, { key: "√", code: "KeyV", altKey: true, repeat: false });
    expect(modes.at(-1)).toBe(false);
    const shown = modes.length;
    fire("keydown", null, { key: "Alt", altKey: true, repeat: true });
    fire("pointermove", save, { clientX: 1, clientY: 1, altKey: true });
    fire("keyup", null, { key: "√", code: "KeyV", altKey: true });
    expect(modes.slice(shown)).not.toContain(true);
    fire("keyup", null, { key: "Alt" });
    fire("keydown", null, { key: "Alt", repeat: false }); // Alt alone points again
    expect(modes.at(-1)).toBe(true);
  } finally { off(); delete (doc as unknown as Record<string, unknown>).elementFromPoint; }
});

test("a text selection goes with the next message, also after focus moved to the composer", () => {
  select(para, "this month");
  selected = null; // the textarea took the focus
  fire("selectionchange", null);
  expect(takeFocusLine("what about it", false)).toBe('Owner is pointing at: text "this month" on /x (ref intro)');
});

test("a selection that runs into a private region (a chat) is not sent", () => {
  spans = save; // the fake document lists every element for any selector
  select(para, "this month and what a friend wrote");
  spans = null;
  expect(takeFocusLine("what about it", false)).toBeUndefined();
});

test("a selection he clicked away from is dropped", () => {
  select(para, "this month");
  selected = null;
  fire("click", save);
  expect(takeFocusLine("hello", false)).toBeUndefined();
});

test("spoken words that do not ask about the screen carry no guess", () => {
  fire("click", save);
  expect(takeFocusLine("apakah itu bug?", true)).toBeUndefined();
  expect(takeFocusLine("ini sudah jalan, itu juga", true)).toBeUndefined();
});

test("spoken words that ask about the screen carry the guess as a may-be", async () => {
  fire("click", save);
  expect(takeFocusLine("tombol ini untuk apa?", true)).toBe(`Owner may be pointing at: ${SAVE}`);
  stop();
  stop = trackFocus(doc);
  await restOn(save);
  holdFocus();
  expect(takeFocusLine("what is this", true)).toBe(`Owner may be pointing at: ${SAVE}`);
});

test("asksAboutScreen needs an explicit phrase", () => {
  for (const w of ["yang ini apa", "Tombol ini", "bagian ini salah", "di sini kenapa", "disini", "What is this?", "this button", "look here"]) expect(asksAboutScreen(w)).toBe(true);
  for (const w of ["ini", "itu", "apakah itu bug?", "kali ini", "where is the report", "this week"]) expect(asksAboutScreen(w)).toBe(false);
});

/** The first element with an onClick in a rendered tree. */
function clickOf(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(clickOf).find(Boolean);
  const p = (node as ReactElement<{ onClick?: () => void; children?: ReactNode }> | null)?.props;
  return p ? p.onClick ?? clickOf(p.children) : undefined;
}

test("the composer shows the pick as a chip; removing it drops it", () => {
  expect(renderToStaticMarkup(<PointingChip />)).toBe("");
  fire("click", save, { altKey: true });
  const html = renderToStaticMarkup(<PointingChip />);
  expect(html).toContain("Pointing at:</span> Save</p>");
  expect(html).toContain('aria-label="Remove what you point at"');
  expect(html).toContain("max-sm:size-11");
  clickOf(PickChip({ pick: getFocusPick()!, onRemove: () => setFocusPick(null) }))!();
  expect(takeFocusLine("fix it", false)).toBeUndefined();
});

test("an old raw line in a sent bubble renders as a chip; other brackets stay as typed", () => {
  const raw = 'apa ini\n\n[Owner is pointing at: fold "request_file (cm)0s" on /workspace (ref fold:request_file (cm)0s)]';
  expect(splitPointing(raw)).toMatchObject({ text: "apa ini", pointing: { label: "request_file (cm)0s", sure: true } });
  const html = renderToStaticMarkup(<TranscriptItem m={{ id: "1", role: "user", text: raw, tools: [] } as never} />);
  expect(html).toContain("Pointing at: request_file (cm)0s");
  expect(html).not.toContain("[Owner");
  expect(splitPointing(`x\n\n[Owner may be pointing at: ${SAVE}]`).pointing).toMatchObject({ sure: false });
  for (const t of ["see [Owner is pointing at: this] please", `[Owner is pointing at: ${SAVE}] and more`, "list\n\n[1]"]) expect(splitPointing(t)).toEqual({ text: t, pointing: null, voice: null });
});
