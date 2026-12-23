import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { escapeDoes } from "../src/web/components/workspace.composer.tsx";
import { DOUBLE_ESC_MS, freshEscape, onFreeEscape, takeEscape } from "../src/web/lib/escape.ts";

// An Esc that closed a menu also stopped the work, and stopping denies the approval that waits. Esc does the smallest thing first.

/** One page: a window target, what the browser itself would close (`open`), and a clock that never repeats between tests. */
let win: EventTarget;
let open = false;
let stopped = 0;
let clock = 1_000_000;
let off = () => {};

const press = (over: Record<string, unknown> = {}, after = 10_000) => {
  clock += after;
  const e = new Event("keydown", { cancelable: true });
  for (const [k, v] of Object.entries({ key: "Escape", timeStamp: clock, ...over })) Object.defineProperty(e, k, { value: v });
  win.dispatchEvent(e);
  return e;
};
const listen = (fn: (e: KeyboardEvent) => void, capture = false) => win.addEventListener("keydown", fn as never, capture);

beforeEach(() => {
  win = new EventTarget();
  open = false;
  stopped = 0;
  off = onFreeEscape(() => { stopped++; }, win as never, () => open);
});
afterEach(() => off());

describe("Esc with work running", () => {
  test("nothing open: it stops the work, once per press", () => {
    press();
    expect(stopped).toBe(1);
    press({ key: "a" });
    expect(stopped).toBe(1);
  });

  test("an open menu whose button still has the focus: only the menu closes", () => {
    open = true;
    press(); // the target is not inside the menu, and the browser closes it after the handlers
    expect(stopped).toBe(0);
  });

  test("a menu that is gone by the time the key arrives still counts", () => {
    open = true;
    listen(() => { open = false; }, true);
    press();
    expect(stopped).toBe(0);
  });

  test("a panel that listens on the page, opened after the message box: only the panel closes", () => {
    let panel = true;
    listen((e) => { if (panel && takeEscape(e, false)) panel = false; });
    press();
    expect([panel, stopped]).toEqual([false, 0]);
    press();
    expect(stopped).toBe(1);
  });

  test("two layers: one Esc closes one of them", () => {
    const closed: string[] = [];
    for (const name of ["top", "under"]) listen((e) => { if (!closed.includes(name) && takeEscape(e, false)) closed.push(name); });
    press();
    expect(closed).toEqual(["top"]);
    press();
    expect(closed).toEqual(["top", "under"]);
    expect(stopped).toBe(0);
  });

  test("a second Esc right after one that closed something does not stop the work; a later one does", () => {
    open = true;
    press();
    open = false;
    press({}, DOUBLE_ESC_MS - 100);
    expect(stopped).toBe(0);
    press({}, DOUBLE_ESC_MS);
    expect(stopped).toBe(1);
  });

  test("a held key closes one thing and never goes on to stop the work", () => {
    open = true;
    press();
    open = false;
    for (let i = 0; i < 30; i++) press({ repeat: true }, 40);
    expect(stopped).toBe(0);
    press({ repeat: true }, 5_000);
    expect(stopped).toBe(0);
  });

  test("an Esc that ends a word being composed, or one with a modifier, stops nothing", () => {
    press({ isComposing: true });
    press({ keyCode: 229 });
    press({ metaKey: true });
    expect(stopped).toBe(0);
  });

  test("an Esc another handler stopped or marked is used", () => {
    listen((e) => e.preventDefault());
    press();
    expect(stopped).toBe(0);
  });

  test("the message box gone: nothing listens", () => {
    off();
    press();
    expect(stopped).toBe(0);
  });
});

describe("takeEscape", () => {
  const key = (over = {}) => { const e = { key: "Escape", defaultPrevented: false, preventDefault: () => { e.defaultPrevented = true; }, ...over }; return e; };

  test("marks the Esc it takes, and takes it once", () => {
    const e = key();
    expect([takeEscape(e, false), e.defaultPrevented, takeEscape(e, false)]).toEqual([true, true, false]);
  });

  test("leaves an Esc of a menu or dialog above, a held key and other keys", () => {
    const e = key();
    expect([takeEscape(e, true), e.defaultPrevented]).toEqual([false, false]);
    expect(takeEscape(key({ repeat: true }), false)).toBe(false);
    expect(freshEscape(key({ key: "Enter" }))).toBe(false);
  });
});

describe("what a free Esc does in the message box", () => {
  test("closes its own list first, else stops the work", () => {
    expect(escapeDoes({ list: true, working: true, waiting: false })).toBe("close-list");
    expect(escapeDoes({ list: false, working: true, waiting: false })).toBe("stop");
    expect(escapeDoes({ list: false, working: false, waiting: false })).toBeNull();
  });

  test("never answers an approval", () => {
    expect(escapeDoes({ list: false, working: true, waiting: true })).toBeNull();
    expect(escapeDoes({ list: true, working: true, waiting: true })).toBe("close-list");
  });
});
