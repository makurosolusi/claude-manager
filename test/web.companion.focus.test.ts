import { expect, test } from "bun:test";
import {
  CLICK_FRESH_MS, createFocusTracker, describeFocus, FOCUS_SKIP_ATTR, focusLine, HELD_FOCUS_MS, holdFocus, HOVER_HOLD_MS, pickFocus, setFocusCapture, takeFocusLine,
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

test("the guess: a click within CLICK_FRESH_MS, else a hover held HOVER_HOLD_MS; a selection is labelled by its text", () => {
  const save = el("BUTTON", {}, "Save");
  const label = el("SPAN", {}, "Voice");
  const tab = el("BUTTON", { role: "tab" }).add(label);
  const para = el("P", { "data-spot": "intro" }, "Spend this month");
  const { tr, tick } = setup();
  tr.hover(E(label));
  expect(pickFocus(tr.candidates(), "/x")).toBeNull(); // hover not held yet
  tick(HOVER_HOLD_MS);
  expect(pickFocus(tr.candidates(), "/x")).toEqual({ ref: "tab:Voice", role: "tab", label: "Voice", route: "/x", from: "hover" });
  tr.click(E(save));
  expect(pickFocus(tr.candidates(), "/x")).toMatchObject({ ref: "button:Save", from: "click" });
  expect(pickFocus([{ el: E(para), text: "this  month", from: "selection" }], "/x")).toEqual({ ref: "intro", role: "text", label: "this month", route: "/x", from: "selection" });
  tick(CLICK_FRESH_MS + 1);
  expect(pickFocus(tr.candidates(), "/x")).toMatchObject({ ref: "tab:Voice", from: "hover" }); // stale click falls through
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
  expect(tr.candidates()).toEqual([]);
  tick(1);
  tr.click(E(mic));
  tr.hover(E(mic));
  expect(tr.candidates()).toEqual([]); // the mic click did not count and the hover left B
});

test("masking: no password, key/token field or owner-only part; a textbox is named by its label, never its value", () => {
  const pw = el("INPUT", { type: "password", "aria-label": "Password" });
  const token = el("INPUT", { type: "text", "aria-label": "API token" });
  const owner = el("DIV", { "data-drive": "owner" }).add(el("BUTTON", {}, "Approve"));
  const name = el("INPUT", { type: "text", "aria-label": "Name" });
  name.value = "private value";
  expect(describeFocus(E(pw))).toBeNull();
  expect(describeFocus(E(token))).toBeNull();
  for (const label of ["Kunci API", "Kata sandi", "Rahasia"]) expect(describeFocus(E(el("INPUT", { type: "text", "aria-label": label })))).toBeNull();
  expect(describeFocus(E(owner.children[0]!))).toBeNull();
  expect(describeFocus(E(name))).toEqual({ ref: "textbox:Name", role: "textbox", label: "Name" });
  expect(describeFocus(E(el("DIV")))).toBeNull(); // nothing to name
  const { tr } = setup();
  tr.click(E(pw));
  expect(pickFocus(tr.candidates(), "/x")).toBeNull(); // a secret is skipped, not sent
  const copy = el("BUTTON", {}, `copy ${SECRET}`);
  const line = JSON.stringify(pickFocus([{ el: E(copy), from: "click" }, { el: E(name), from: "hover" }], "/x"));
  expect(line).not.toContain("abcdefghijklmnop");
  expect(line).not.toContain("private value");
});

test("clicks on the companion, the composer, the mic and send buttons are not pointing", () => {
  const ignored = [
    el("DIV", { "data-companion": "" }).add(el("BUTTON", {}, "Close")).children[0]!,
    el("TEXTAREA", { id: "workspace-composer", "aria-label": "Message" }),
    el("DIV", { class: "group/composer flex" }).add(el("BUTTON", { "aria-label": "Add files" })).children[0]!,
    // Marked, not known by an English name: the mic and "End conversation" (test/conversation.app.test.ts, test/web.lang.test.ts), send buttons.
    el("BUTTON", { [FOCUS_SKIP_ATTR]: "", "aria-label": "Bicara" }), el("BUTTON", { [FOCUS_SKIP_ATTR]: "", "aria-label": "Kirim" }),
  ];
  const { tr } = setup();
  for (const e of ignored) tr.click(E(e));
  expect(tr.candidates()).toEqual([]);
  tr.click(E(el("BUTTON", {}, "Talk"))); // a page button whose text says Talk still counts: only the marked mic is skipped
  expect(tr.candidates()).toHaveLength(1);
});

test("a turn keeps the guess from when speech started; a stale hold is captured again; the hold is used once", () => {
  const at = (ref: string) => ({ ref, role: "button", label: ref, route: "/x", from: "click" as const });
  const take = (now: number) => takeFocusLine("what is this", true, now);
  let now = at("first");
  setFocusCapture(() => now);
  holdFocus(1_000);
  now = at("later");
  expect(take(1_000 + HELD_FOCUS_MS)).toContain("(ref first)");
  expect(take(1_000 + HELD_FOCUS_MS)).toContain("(ref later)"); // no hold left: captured at send
  now = at("first");
  holdFocus(1_000);
  now = at("later");
  expect(take(1_001 + HELD_FOCUS_MS)).toContain("(ref later)");
  setFocusCapture(null);
  expect(take(1_000)).toBeUndefined(); // no browser page here: nothing to say
});

test("focusLine is one short line for the message", () => {
  expect(focusLine({ ref: "button:Save", role: "button", label: 'Save "now"', route: "/settings/voice", from: "click" }))
    .toBe(`Owner is pointing at: button "Save 'now'" on /settings/voice (ref button:Save)`);
});
