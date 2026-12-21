import { expect, test } from "bun:test";
import {
  CLICK_FRESH_MS, createFocusTracker, describeFocus, FOCUS_SKIP_ATTR, focusLine, HOVER_HOLD_MS, pickFocus,
} from "../src/web/lib/companion.focus.ts";
import { el, type FakeEl } from "./web.drive.fake.ts";

// T-857 (P3): what the owner points at goes with his message: selection, else a fresh click, else a held hover; never values or secrets.

const E = (e: FakeEl) => e as unknown as Element;
// test-only value shaped like a key
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";

function setup() {
  let t = 1_000;
  const tr = createFocusTracker(() => t);
  return { tr, tick: (ms: number) => void (t += ms) };
}

test("priority: the selection, else a click within CLICK_FRESH_MS, else a hover held HOVER_HOLD_MS", () => {
  const save = el("BUTTON", {}, "Save");
  const label = el("SPAN", {}, "Voice");
  const tab = el("BUTTON", { role: "tab" }).add(label);
  const para = el("P", { "data-spot": "intro" }, "Spend this month");
  const { tr, tick } = setup();
  tr.hover(E(label));
  expect(pickFocus(tr.candidates(null), "/x")).toBeNull(); // hover not held yet
  tick(HOVER_HOLD_MS);
  expect(pickFocus(tr.candidates(null), "/x")).toEqual({ ref: "tab:Voice", role: "tab", label: "Voice", route: "/x", from: "hover" });
  tr.click(E(save));
  expect(pickFocus(tr.candidates(null), "/x")).toMatchObject({ ref: "button:Save", from: "click" });
  expect(pickFocus(tr.candidates({ el: E(para), text: "this  month" }), "/x")).toEqual({ ref: "intro", role: "text", label: "this month", route: "/x", from: "selection" });
  tick(CLICK_FRESH_MS + 1);
  expect(pickFocus(tr.candidates(null), "/x")).toMatchObject({ ref: "tab:Voice", from: "hover" }); // stale click falls through
});

test("a hover restarts its hold when the named thing changes; skipped controls (the mic) are ignored", () => {
  const a = el("BUTTON", {}, "A");
  const b = el("BUTTON", {}, "B");
  const mic = el("BUTTON", { [FOCUS_SKIP_ATTR]: "" }, "Talk");
  const { tr, tick } = setup();
  tr.hover(E(a));
  tick(HOVER_HOLD_MS - 1);
  tr.hover(E(b));
  tick(HOVER_HOLD_MS - 1);
  expect(tr.candidates(null)).toEqual([]);
  tick(1);
  tr.click(E(mic));
  tr.hover(E(mic));
  expect(tr.candidates(null)).toEqual([]); // the mic click did not count and the hover left B
});

test("masking: no password, key/token field or owner-only part; a textbox is named by its label, never its value", () => {
  const pw = el("INPUT", { type: "password", "aria-label": "Password" });
  const token = el("INPUT", { type: "text", "aria-label": "API token" });
  const owner = el("DIV", { "data-drive": "owner" }).add(el("BUTTON", {}, "Approve"));
  const name = el("INPUT", { type: "text", "aria-label": "Name" });
  name.value = "private value";
  expect(describeFocus(E(pw))).toBeNull();
  expect(describeFocus(E(token))).toBeNull();
  expect(describeFocus(E(owner.children[0]!))).toBeNull();
  expect(describeFocus(E(name))).toEqual({ ref: "textbox:Name", role: "textbox", label: "Name" });
  expect(describeFocus(E(el("DIV")))).toBeNull(); // nothing to name
  const { tr } = setup();
  tr.click(E(pw));
  expect(pickFocus(tr.candidates(null), "/x")).toBeNull(); // a secret is skipped, not sent
  const copy = el("BUTTON", {}, `copy ${SECRET}`);
  const line = JSON.stringify(pickFocus([{ el: E(copy), from: "click" }, { el: E(name), from: "hover" }], "/x"));
  expect(line).not.toContain("abcdefghijklmnop");
  expect(line).not.toContain("private value");
});

test("focusLine is one short line for the message", () => {
  expect(focusLine({ ref: "button:Save", role: "button", label: 'Save "now"', route: "/settings/voice", from: "click" }))
    .toBe(`Owner is pointing at: button "Save 'now'" on /settings/voice (ref button:Save)`);
});
