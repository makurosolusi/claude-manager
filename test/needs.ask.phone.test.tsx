// T-2117: on a 390 px phone the three quick questions about a waiting item must all be readable beside "Another chat".
// Seen in Chrome: the row was one scrolling line, 255 px wide for 442 px of buttons, so "What do you advise?" was cut and
// "What if I wait?" was not on screen. No layout engine here, so the test holds the markup: one row that wraps, with nothing in it
// that keeps the questions together as a block (the way to another chat would then stand alone on a line of its own).
import { afterAll, afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem } from "../src/needs/needs.types.ts";
import { PointingChip } from "../src/web/components/pointing.chip.tsx";
import { pickNeed, pickTask, setFocusPick } from "../src/web/lib/companion.focus.ts";

const realLocation = globalThis.location;
Object.assign(globalThis, { location: { hash: "" } });
afterAll(() => void Object.assign(globalThis, { location: realLocation }));
afterEach(() => setFocusPick(null));

// made up, test-only
const item: NeedItem = { key: "question:1", keys: ["question:1"], kind: "question", at: 1, managerId: "m1", taskId: null, title: "May I start?", tone: "warning", canSnooze: false };

for (const [what, pick] of [["a waiting item", () => pickNeed({ item, title: item.title }, "m1")], ["a request", () => pickTask(7, "Fix the footer")]] as const) {
  test(`the quick questions about ${what} wrap instead of running off a phone screen`, () => {
    pick();
    const html = renderToStaticMarkup(createElement(PointingChip, { chat: "m1", onAsk: () => {} }));
    const [, row, group] = /<div class="([^"]*)"><div role="group" aria-label="Quick questions" class="([^"]*)"/.exec(html)!;
    expect(row!.split(" ")).toContain("flex-wrap");
    expect(group).toBe("contents");
  });
}
