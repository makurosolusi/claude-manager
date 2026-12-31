// The small windows of the chat apps: one for each app, never a second while the first can be reached.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { forgetWindows, SAME_CLICK_MS, showWindow, wasOpened } from "../src/web/lib/messages.window.ts";

// test-only fixtures
const real = Object.getOwnPropertyDescriptor(globalThis, "window");
const WEB = "https://web.example.test";
class Fake { closed = false; opener: unknown = "the page"; focused = 0; steps: string[] = []; location: { href: string }; constructor() { const steps = this.steps; const self = this; this.location = { set href(v: string) { steps.push(`${v} opener=${self.opener}`); } } as { href: string }; } focus() { this.focused++; } }
let made: Fake[] = [];
let asked: unknown[][] = [];
let blocks = false;

beforeEach(() => {
  made = []; asked = []; blocks = false;
  forgetWindows();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { open: (...a: unknown[]) => { asked.push(a); if (blocks) return null; made.push(new Fake()); return made.at(-1); } } });
});
afterAll(() => { forgetWindows(); if (real) Object.defineProperty(globalThis, "window", real); else delete (globalThis as { window?: unknown }).window; });

test("opens an empty small window, cuts its way back to this page, and only then sends it to the address", () => {
  expect(wasOpened("a")).toBe(false);
  expect(showWindow("a", WEB, 0)).toBe("opened");
  expect(asked).toEqual([["", "", "popup,width=480,height=720"]]);
  expect(made[0]!.steps).toEqual([`${WEB} opener=null`]);
  expect(wasOpened("a")).toBe(true);
});

test("a second click brings the window forward, however late", () => {
  showWindow("a", WEB, 0);
  expect(showWindow("a", WEB, 3_600_000)).toBe("forward");
  expect([made.length, made[0]!.focused]).toEqual([1, 1]);
});

test("a cut or closed window: a double click still makes one, a later click a new one", () => {
  showWindow("a", WEB, 0);
  made[0]!.closed = true;
  expect(showWindow("a", WEB, SAME_CLICK_MS - 1)).toBe("forward");
  expect(made.length).toBe(1);
  expect(showWindow("a", WEB, SAME_CLICK_MS)).toBe("opened");
  expect(made.length).toBe(2);
});

test("each app has its own window", () => {
  showWindow("a", WEB, 0);
  expect(showWindow("b", WEB, 0)).toBe("opened");
  expect(made.length).toBe(2);
});

test("a blocked window is said and not remembered, so the next click tries again", () => {
  blocks = true;
  expect(showWindow("a", WEB, 0)).toBe("blocked");
  expect(wasOpened("a")).toBe(false);
  blocks = false;
  expect(showWindow("a", WEB, 1)).toBe("opened");
});
