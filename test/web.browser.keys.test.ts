import { describe, expect, test } from "bun:test";
import { BROWSER_KEY_COMMANDS, type BrowserInputEvent } from "../src/server/managers.types.ts";
import { buttonOf, ClickCounter, commandsOf, heldButton, isMacPlatform, isPasteKey, keyEvent, modifiersOf, virtualKeyCode, wheelPixels } from "../src/web/lib/browser.keys.ts";

const MAC = true;
const PC = false;

describe("modifiers", () => {
  test("Alt 1, Ctrl 2, Meta 4, Shift 8, combined", () => {
    expect(modifiersOf({})).toBe(0);
    expect(modifiersOf({ altKey: true })).toBe(1);
    expect(modifiersOf({ ctrlKey: true })).toBe(2);
    expect(modifiersOf({ metaKey: true })).toBe(4);
    expect(modifiersOf({ shiftKey: true })).toBe(8);
    expect(modifiersOf({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(15);
  });
  test("platform", () => {
    expect(isMacPlatform("MacIntel")).toBe(true);
    expect(isMacPlatform("iPhone")).toBe(true);
    expect(isMacPlatform("Win32")).toBe(false);
    expect(isMacPlatform("Linux x86_64")).toBe(false);
  });
});

describe("virtual key codes", () => {
  test("by physical code, then by key", () => {
    expect(virtualKeyCode("a", "KeyA")).toBe(65);
    expect(virtualKeyCode("å", "KeyA")).toBe(65); // Alt+A on a Mac still is the A key
    expect(virtualKeyCode("1", "Digit1")).toBe(49);
    expect(virtualKeyCode("Enter", "Enter")).toBe(13);
    expect(virtualKeyCode("Escape", "Escape")).toBe(27);
    expect(virtualKeyCode("ArrowLeft", "ArrowLeft")).toBe(37);
    expect(virtualKeyCode("F5", "F5")).toBe(116);
    expect(virtualKeyCode(";", "Semicolon")).toBe(186);
    expect(virtualKeyCode("z")).toBe(90);
    expect(virtualKeyCode("Unidentified")).toBe(0);
  });
});

describe("keys", () => {
  test("a typing key is a keyDown with text, and a keyUp without", () => {
    expect(keyEvent("down", { key: "z", code: "KeyZ" }, MAC)).toEqual({ type: "input_keyboard", eventType: "keyDown", key: "z", code: "KeyZ", text: "z", windowsVirtualKeyCode: 90, modifiers: 0 });
    expect(keyEvent("down", { key: "Z", code: "KeyZ", shiftKey: true }, MAC)).toMatchObject({ eventType: "keyDown", text: "Z", modifiers: 8 });
    expect(keyEvent("up", { key: "z", code: "KeyZ" }, MAC)).toEqual({ type: "input_keyboard", eventType: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 0 });
  });
  test("Enter types a carriage return so forms submit; other named keys are rawKeyDown", () => {
    expect(keyEvent("down", { key: "Enter", code: "Enter" }, PC)).toMatchObject({ eventType: "keyDown", text: "\r", windowsVirtualKeyCode: 13 });
    expect(keyEvent("down", { key: "Tab", code: "Tab", shiftKey: true }, PC)).toMatchObject({ eventType: "rawKeyDown", windowsVirtualKeyCode: 9, modifiers: 8 });
    expect(keyEvent("down", { key: "Backspace", code: "Backspace" }, PC)).not.toHaveProperty("text");
  });
  test("Esc reaches the page (v1 dropped it)", () => {
    expect(keyEvent("down", { key: "Escape", code: "Escape" }, MAC)).toMatchObject({ eventType: "rawKeyDown", key: "Escape", windowsVirtualKeyCode: 27 });
    expect(keyEvent("up", { key: "Escape", code: "Escape" }, MAC)).toMatchObject({ eventType: "keyUp", key: "Escape" });
  });
  test("Meta+A on a Mac and Ctrl+A elsewhere select all through the selectAll command", () => {
    expect(keyEvent("down", { key: "a", code: "KeyA", metaKey: true }, MAC)).toEqual({ type: "input_keyboard", eventType: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] });
    expect(keyEvent("down", { key: "a", code: "KeyA", ctrlKey: true }, PC)).toMatchObject({ eventType: "rawKeyDown", modifiers: 2, commands: ["selectAll"] });
    expect(keyEvent("down", { key: "a", code: "KeyA", ctrlKey: true }, MAC)).not.toHaveProperty("commands"); // on a Mac, select all is Meta+A
    expect(keyEvent("down", { key: "a", code: "KeyA", ctrlKey: true }, MAC)).not.toHaveProperty("text");
  });
  test("shortcut commands follow the platform, Shift moves extend the selection", () => {
    expect(commandsOf({ key: "c", metaKey: true }, MAC)).toEqual(["copy"]);
    expect(commandsOf({ key: "x", ctrlKey: true }, PC)).toEqual(["cut"]);
    expect(commandsOf({ key: "z", metaKey: true }, MAC)).toEqual(["undo"]);
    expect(commandsOf({ key: "Z", metaKey: true, shiftKey: true }, MAC)).toEqual(["redo"]);
    expect(commandsOf({ key: "y", ctrlKey: true }, PC)).toEqual(["redo"]);
    expect(commandsOf({ key: "ArrowLeft", metaKey: true }, MAC)).toEqual(["moveToBeginningOfLine"]);
    expect(commandsOf({ key: "ArrowRight", metaKey: true, shiftKey: true }, MAC)).toEqual(["moveToEndOfLineAndModifySelection"]);
    expect(commandsOf({ key: "ArrowLeft", altKey: true }, MAC)).toEqual(["moveWordLeft"]);
    expect(commandsOf({ key: "ArrowDown", metaKey: true }, MAC)).toEqual(["moveToEndOfDocument"]);
    expect(commandsOf({ key: "ArrowRight", ctrlKey: true, shiftKey: true }, PC)).toEqual(["moveWordRightAndModifySelection"]);
    expect(commandsOf({ key: "Home" }, PC)).toEqual(["moveToBeginningOfLine"]);
    expect(commandsOf({ key: "End", ctrlKey: true }, PC)).toEqual(["moveToEndOfDocument"]);
    expect(commandsOf({ key: "a" }, MAC)).toBeUndefined();
    expect(commandsOf({ key: "Home" }, MAC)).toBeUndefined();
  });
  test("paste is left to the browser's paste event; composition keys are not sent", () => {
    expect(isPasteKey({ key: "v", metaKey: true }, MAC)).toBe(true);
    expect(isPasteKey({ key: "v", ctrlKey: true }, PC)).toBe(true);
    expect(isPasteKey({ key: "v", ctrlKey: true }, MAC)).toBe(false);
    expect(isPasteKey({ key: "v" }, PC)).toBe(false);
    expect(keyEvent("down", { key: "a", isComposing: true }, MAC)).toBeNull();
    expect(keyEvent("down", { key: "Process", keyCode: 229 }, MAC)).toBeNull();
  });
  test("every key event is a valid server input event", () => {
    const wire: BrowserInputEvent | null = keyEvent("down", { key: "ArrowLeft", metaKey: true, shiftKey: true }, MAC);
    expect(wire).toMatchObject({ commands: ["moveToBeginningOfLineAndModifySelection"] });
    for (const c of commandsOf({ key: "ArrowLeft", metaKey: true, shiftKey: true }, MAC)!) expect(BROWSER_KEY_COMMANDS).toContain(c);
  });
  test("an emoji or accented key types its text", () => {
    expect(keyEvent("down", { key: "é", code: "KeyE", altKey: true }, MAC)).toMatchObject({ eventType: "keyDown", text: "é", modifiers: 1 });
    expect(keyEvent("down", { key: "😀" }, MAC)).toMatchObject({ eventType: "keyDown", text: "😀" });
  });
});

describe("pointer", () => {
  test("buttons, and Ctrl+click on a Mac is a right click", () => {
    expect(buttonOf(0, {}, MAC)).toBe("left");
    expect(buttonOf(0, { ctrlKey: true }, MAC)).toBe("right");
    expect(buttonOf(0, { ctrlKey: true }, PC)).toBe("left");
    expect(buttonOf(1, {}, PC)).toBe("middle");
    expect(buttonOf(2, {}, PC)).toBe("right");
    expect(buttonOf(3, {}, PC)).toBe("none");
    expect(heldButton(0)).toBe("none");
    expect(heldButton(1)).toBe("left");
    expect(heldButton(2)).toBe("right");
    expect(heldButton(4)).toBe("middle");
  });
  test("click count: fast presses in place count up; slow, far or another button start over", () => {
    const c = new ClickCounter();
    expect(c.press(10, 10, 0, "left")).toBe(1);
    expect(c.press(12, 11, 200, "left")).toBe(2);
    expect(c.press(12, 11, 400, "left")).toBe(3);
    expect(c.press(12, 11, 1000, "left")).toBe(1); // too slow
    expect(c.press(30, 11, 1100, "left")).toBe(1); // too far
    expect(c.press(30, 11, 1200, "right")).toBe(1); // another button
  });
  test("wheel deltas: pixels as is, lines ×16, pages × the height", () => {
    expect(wheelPixels(53, 0, 800)).toBe(53);
    expect(wheelPixels(3, 1, 800)).toBe(48);
    expect(wheelPixels(1, 2, 800)).toBe(800);
  });
});
