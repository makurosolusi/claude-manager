import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { Draft } from "../src/web/components/request.similar.tsx";
import type { Journey } from "../src/board/journey.types.ts";

const realStore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const store = new Map<string, string>();
let restore = () => {};
beforeAll(() => {
  restore = installTinyDom();
  (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus = () => {}; // the card returns focus to its button
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  if (realStore) Object.defineProperty(globalThis, "localStorage", realStore); else delete (globalThis as { localStorage?: unknown }).localStorage;
  delete (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus;
  delete (window as { innerHeight?: number }).innerHeight; // the tiny window is shared by every file
  restore();
});

const journeys: Journey[] = [{ requestId: 1, title: "Add a login page", asked: "", askedAt: 0, state: "working", steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: 0 }];

/** Whether the card is drawn open in a window this tall. */
function openAt(height: number, after?: (box: HTMLElement) => void): boolean {
  (window as unknown as { innerHeight: number }).innerHeight = height;
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(createElement(JourneyCard, { chatId: "a", journeys, hidePaths: false })));
  if (after) flushSync(() => after(box));
  const open = markupOf(box).includes('aria-expanded="true"');
  flushSync(() => root.unmount());
  return open;
}

describe("the task strip on a short window", () => {
  test("starts folded there only, and his own choice wins and is remembered", () => {
    expect(openAt(900)).toBe(true);
    expect(openAt(640)).toBe(false);
    expect(openAt(640, (box) => press(box, "Show the running requests"))).toBe(true);
    expect(openAt(640)).toBe(true);
  });
});

test("the box's last text is there for a line that is drawn again", () => {
  const draft = new Draft();
  expect(draft.text).toBeNull();
  draft.type("half a sentence");
  expect(draft.text).toBe("half a sentence");
});
