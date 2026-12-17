import { describe, expect, test } from "bun:test";
import { inputChunks } from "../src/web/lib/managers.term.ts";
import { readNames, withName } from "../src/web/lib/terminal.tabs.ts";
import { isMacPlatform, SWALLOW, terminalKeyBytes, type KeyLike } from "../src/web/lib/terminal.keys.ts";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({ type: "keydown", key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

describe("terminal keys on a Mac", () => {
  const mac = (k: string, m: Partial<KeyLike>) => terminalKeyBytes(key(k, m), true);
  test("Alt and Ctrl + arrows move by word", () => {
    expect(mac("ArrowLeft", { altKey: true })).toBe("\x1bb");
    expect(mac("ArrowRight", { altKey: true })).toBe("\x1bf");
    expect(mac("ArrowLeft", { ctrlKey: true })).toBe("\x1bb");
    expect(mac("ArrowRight", { ctrlKey: true })).toBe("\x1bf");
  });
  test("Cmd + arrows go to the line start and end", () => {
    expect(mac("ArrowLeft", { metaKey: true })).toBe("\x01");
    expect(mac("ArrowRight", { metaKey: true })).toBe("\x05");
  });
  test("Alt+Backspace deletes a word, Cmd+Backspace to the line start", () => {
    expect(mac("Backspace", { altKey: true })).toBe("\x1b\x7f");
    expect(mac("Backspace", { metaKey: true })).toBe("\x15");
  });
  test("Shift or Ctrl + Up/Down send nothing instead of printing ;2A", () => {
    for (const k of ["ArrowUp", "ArrowDown"]) for (const m of [{ shiftKey: true }, { ctrlKey: true }]) expect(mac(k, m)).toBe(SWALLOW);
    expect(mac("ArrowLeft", { shiftKey: true })).toBe(SWALLOW);
  });
});

describe("terminal keys elsewhere", () => {
  test("Ctrl+Arrow is a word, Ctrl+Backspace deletes a word, Cmd is not mapped", () => {
    expect(terminalKeyBytes(key("ArrowLeft", { ctrlKey: true }), false)).toBe("\x1bb");
    expect(terminalKeyBytes(key("Backspace", { ctrlKey: true }), false)).toBe("\x1b\x7f");
    expect(terminalKeyBytes(key("Backspace", { metaKey: true }), false)).toBeNull();
  });
});

test("Ctrl+C, Ctrl+V, Cmd+C, plain arrows, plain Backspace and keyups are left to xterm", () => {
  for (const mac of [true, false]) {
    expect(terminalKeyBytes(key("c", { ctrlKey: true }), mac)).toBeNull();
    expect(terminalKeyBytes(key("v", { ctrlKey: true }), mac)).toBeNull();
    expect(terminalKeyBytes(key("c", { metaKey: true }), mac)).toBeNull();
    expect(terminalKeyBytes(key("ArrowLeft"), mac)).toBeNull();
    expect(terminalKeyBytes(key("ArrowUp"), mac)).toBeNull();
    expect(terminalKeyBytes(key("Backspace"), mac)).toBeNull();
    expect(terminalKeyBytes({ ...key("ArrowLeft", { altKey: true }), type: "keyup" }, mac)).toBeNull();
  }
});

test("the PTY bridge passes a modifier CSI whole, so the shell (not the bridge) drops ESC[1", () => {
  const csi = "\x1b[1;3D";
  expect(new TextDecoder().decode(inputChunks(csi)[0])).toBe(csi);
  expect(inputChunks(csi)).toHaveLength(1);
});

test("on the alternate screen (vim, tmux, less) every chord is left to xterm", () => {
  const chords: [string, Partial<KeyLike>][] = [["ArrowLeft", { altKey: true }], ["ArrowRight", { metaKey: true }], ["ArrowUp", { shiftKey: true }], ["ArrowDown", { ctrlKey: true }], ["Backspace", { altKey: true }], ["Backspace", { metaKey: true }]];
  for (const [k, m] of chords) {
    expect(terminalKeyBytes(key(k, m), true, true)).toBeNull();
    expect(terminalKeyBytes(key(k, m), true, false)).not.toBeNull(); // the normal buffer still maps it
  }
});

test("tab names: kept trimmed, an empty name restores the default", () => {
  const a = withName({}, "s1", "  build  ");
  expect(a).toEqual({ s1: "build" });
  expect(withName(a, "s1", "   ")).toEqual({});
  expect(readNames({ getItem: () => "{bad", setItem: () => {} })).toEqual({});
  expect(readNames({ getItem: () => JSON.stringify(a), setItem: () => {} })).toEqual(a);
});

test("platform detection", () => {
  expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
  expect(isMacPlatform({ platform: "Linux x86_64" })).toBe(false);
  expect(isMacPlatform({ platform: "Win32" })).toBe(false);
});
