import { expect, test } from "bun:test";
import { MAX_PASTE_CHARS, toUpstream } from "../src/server/browser.input.ts";
import { BROWSER_KEY_COMMANDS } from "../src/server/managers.types.ts";

// Page input checks (v2 plan wave 1): rawKeyDown with a virtual key code and allowlisted commands (Meta+A needs
// `commands: ["selectAll"]`, spike d), one input_insert_text per paste (spike b), modifiers and wheel pass through.

test("a Meta+A shortcut goes as rawKeyDown with its virtual key code and commands", () => {
  const ev = { type: "input_keyboard", eventType: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] };
  expect(toUpstream(ev)).toEqual([{ type: "input_keyboard", eventType: "rawKeyDown", key: "a", code: "KeyA", text: undefined, windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] }]);
});

test("only allowlisted commands pass; paste is not a command", () => {
  const key = (commands: unknown) => toUpstream({ type: "input_keyboard", eventType: "rawKeyDown", key: "v", commands });
  expect(key(["moveWordLeftAndModifySelection", "undo"])).toBeArray();
  expect(BROWSER_KEY_COMMANDS).not.toContain("paste" as never);
  expect(key(["paste"])).toMatch(/commands must be a list of/);
  expect(key(["insertText"])).toMatch(/commands must be a list of/);
  expect(key("selectAll")).toMatch(/commands must be a list of/);
  expect(toUpstream({ type: "input_keyboard", eventType: "rawKeyDown", key: "a", windowsVirtualKeyCode: 300 })).toMatch(/windowsVirtualKeyCode/);
  expect(toUpstream({ type: "input_keyboard", eventType: "insertText", key: "a" })).toMatch(/a key event needs eventType/);
});

test("a paste is one input_insert_text, unicode counted by character, refused over the limit", () => {
  const text = "Selamat pagi, apa kabar? 😀";
  expect(toUpstream({ type: "input_insert_text", text })).toEqual([{ type: "input_insert_text", text }]);
  expect(toUpstream({ type: "input_insert_text", text: "😀".repeat(MAX_PASTE_CHARS) })).toHaveLength(1); // 10k emoji = 20k UTF-16 units, still fine
  expect(toUpstream({ type: "input_insert_text", text: "x".repeat(MAX_PASTE_CHARS + 1) })).toBe(`binput: paste is over ${MAX_PASTE_CHARS} characters`);
  expect(toUpstream({ type: "input_insert_text", text: "" })).toMatch(/non-empty/);
  expect(toUpstream({ type: "input_insert_text" })).toMatch(/non-empty/);
});

test("the v1 paste still types one keyDown per character (pages loaded before v2)", () => {
  expect(toUpstream({ type: "input_text", text: "hé👋" })).toEqual(["h", "é", "👋"].map((ch) => ({ type: "input_keyboard", eventType: "keyDown", key: ch, text: ch })));
});

test("mouse: button none and modifiers on a wheel; unknown fields are dropped", () => {
  const wheel = { type: "input_mouse", eventType: "mouseWheel", x: 5, y: 6, button: "none", clickCount: 0, deltaX: 0, deltaY: 120, modifiers: 8, evil: "x" };
  expect(toUpstream(wheel)).toEqual([{ type: "input_mouse", eventType: "mouseWheel", x: 5, y: 6, button: "none", clickCount: 0, deltaX: 0, deltaY: 120, modifiers: 8 }]);
  expect(toUpstream({ type: "input_mouse", eventType: "mousePressed", x: 1, y: 2, button: "back" })).toMatch(/button must be/);
  const press = (o: Record<string, unknown>) => toUpstream({ type: "input_mouse", eventType: "mousePressed", x: 1, y: 2, ...o });
  expect(press({ clickCount: 3, modifiers: 15 })).toBeArray();
  for (const bad of [{ clickCount: 4 }, { clickCount: 1.5 }, { clickCount: -1 }]) expect(press(bad)).toMatch(/clickCount must be an integer 0-3/);
  for (const bad of [{ modifiers: 16 }, { modifiers: 2.5 }, { modifiers: -1 }]) expect(press(bad)).toMatch(/modifiers must be an integer 0-15/);
  expect(toUpstream({ type: "input_keyboard", eventType: "keyDown", key: "a", modifiers: 16 })).toMatch(/modifiers must be an integer 0-15/);
  expect(toUpstream({ type: "input_touch" })).toMatch(/event.type must be/);
  expect(toUpstream(null)).toMatch(/event.type must be/);
});
