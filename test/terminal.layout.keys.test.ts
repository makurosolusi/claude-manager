import { expect, test } from "bun:test";
import { layoutKey } from "../src/web/lib/terminal.layout.keys.ts";

const press = (mac: boolean, chord: string, key: string, code: string) =>
  layoutKey({ type: "keydown", key, code, metaKey: chord.includes("meta"), ctrlKey: chord.includes("ctrl"), shiftKey: chord.includes("shift"), altKey: chord.includes("alt") }, mac);
const right = { kind: "split", side: "right" } as const;
const down = { kind: "split", side: "down" } as const;

test("Mac: Cmd+D splits right, Cmd+Shift+D down, Cmd+brackets cycle", () => {
  expect(press(true, "meta", "d", "KeyD")).toEqual(right);
  expect(press(true, "meta shift", "D", "KeyD")).toEqual(down);
  expect(press(true, "meta", "[", "BracketLeft")).toEqual({ kind: "cycle", by: -1 });
  expect(press(true, "meta", "]", "BracketRight")).toEqual({ kind: "cycle", by: 1 });
  expect(press(true, "meta shift", "{", "BracketLeft")).toBeNull();
});

test("Windows and Linux: Ctrl+Shift+D right, Ctrl+Shift+E down", () => {
  expect(press(false, "ctrl shift", "D", "KeyD")).toEqual(right);
  expect(press(false, "ctrl shift", "E", "KeyE")).toEqual(down);
  expect(press(false, "ctrl shift", "{", "BracketLeft")).toEqual({ kind: "cycle", by: -1 });
  expect(press(false, "ctrl shift", "}", "BracketRight")).toEqual({ kind: "cycle", by: 1 });
});

test("Alt+Shift chords read the physical key", () => {
  for (const mac of [true, false]) {
    expect(press(mac, "alt shift", "Ø", "KeyO")).toEqual({ kind: "window" });
    expect(press(mac, "alt shift", "", "KeyK")).toEqual({ kind: "move" });
    expect(press(mac, "alt shift", "˛", "KeyX")).toEqual({ kind: "join" });
    expect(press(mac, "alt", "o", "KeyO")).toBeNull();
    expect(press(mac, "alt shift ctrl", "O", "KeyO")).toBeNull();
  }
});

test("keys that belong to the shell stay with it", () => {
  for (const mac of [true, false]) {
    expect(press(mac, "ctrl", "d", "KeyD")).toBeNull();
    expect(press(mac, "", "d", "KeyD")).toBeNull();
    expect(press(mac, "ctrl", "[", "BracketLeft")).toBeNull();
  }
  expect(press(true, "ctrl shift", "D", "KeyD")).toBeNull();
  expect(press(false, "meta", "d", "KeyD")).toBeNull();
  expect(layoutKey({ type: "keyup", key: "d", code: "KeyD", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBeNull();
});
