import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SinceView } from "../src/since/since.types.ts";
import { NowBody, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { awayWords, SinceLines, sinceMeta } from "../src/web/components/workspace.dock.since.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { clashLine, slowLine } from "../src/web/lib/workspace.now.hints.ts";

const MIN = 60_000;
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
const NOW = at(23, 8);
const view = (over: Partial<SinceView> = {}): SinceView => ({
  span: { from: at(22, 22, 10), to: at(23, 7, 45) }, finished: { count: 2, items: [{ taskId: 7, title: "Menu", project: "app" }, { taskId: 8, title: "Logo", project: "shop" }] },
  stuck: { count: 1, items: [{ taskId: 9, title: "Deploy", project: "app" }] }, newNeeds: 3, cost: { usd: 4.2, about: true, items: [{ project: "app", usd: 4.2 }] }, ...over,
});
const lines = (v: SinceView) => renderToStaticMarkup(createElement(SinceLines, { view: v, now: NOW, onOpen: () => {} }));

describe("Since you left", () => {
  test("three lines that open to links; what waits is only counted", () => {
    const out = lines(view());
    expect(out.match(/<details/g)).toHaveLength(3);
    expect(out).toContain("Yesterday 22:10 to 07:45 · 3 new in Needs you</p>");
    expect(out).toContain(">2 finished</span>");
    expect(out).toContain("Menu, Logo");
    expect(out).toMatch(/href="[^"]*task=T-7[^"]*"/);
    expect(out).toContain(">About $4.20 spent</span>");
    expect(out).toContain('href="#/analytics"');
  });
  test("a line with nothing to say is not there", () => {
    const out = lines(view({ stuck: { count: 0, items: [] }, newNeeds: 0, cost: null }));
    expect(out.match(/<details/g)).toHaveLength(1);
    expect(out).not.toMatch(/stuck|Needs you|\$/);
    expect(sinceMeta(view())).toBe("2 finished · 1 stuck or failed");
  });
  test("the day is said only when it is another one", () => {
    expect([awayWords({ from: at(23, 6), to: at(23, 7) }, NOW), awayWords({ from: at(18, 18), to: at(23, 7) }, NOW)]).toEqual(["06:00 to 07:00", "Fri 18 Dec 18:00 to 07:00"]);
  });
  test("a saved order from before the card gets it right after Needs you, wherever he put that", () => {
    // The video card stands above them all: it is there only while a video is open.
    expect(orderCards(["now", "work"]).slice(0, 5)).toEqual(["video", "needs", "since", "now", "work"]);
    expect(orderCards(["now", "needs", "work"]).slice(0, 5)).toEqual(["video", "now", "needs", "since", "work"]);
    expect(orderCards(["needs", "now", "work"]).slice(0, 5)).toEqual(["video", "needs", "since", "now", "work"]);
    expect(orderCards(["now", "since", "needs"]).slice(0, 4)).toEqual(["video", "now", "since", "needs"]);
  });
});

describe("the hints of Working now", () => {
  const bots = [{ taskId: "a", name: "coder", nickname: "Cody", step: "Editing files", since: new Date(NOW).toISOString() }, { taskId: "b", name: "reviewer", nickname: "Remy", step: "Editing files", since: new Date(NOW).toISOString() }];
  const slow = { taskId: "b", role: "architect", forMs: 41 * MIN, usualMs: 12 * MIN };
  test("who is on one file, in words; only helpers on screen count", () => {
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "b"] }], bots)).toBe("Cody and Remy are both changing src/a.ts");
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "b"] }, { file: "src/b.ts", taskIds: ["a", "b"] }], bots)).toBe("Cody and Remy are both changing src/a.ts and 1 more file");
    expect(clashLine([{ file: "x", taskIds: ["a", "b"] }], [bots[0]!, { ...bots[1]!, nickname: "Cody" }])).toBe("2 helpers are changing x");
    expect(clashLine([{ file: "src/a.ts", taskIds: ["a", "gone"] }], bots)).toBeNull();
    expect(slowLine(slow)).toBe("41m so far; an architect usually takes 12m");
  });
  test("both stand in the card, and nothing without hints", () => {
    const run: RunData = { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true } as Speaker, live: true, mood: "waiting", label: "Waiting", bots, shells: [], shellInfos: [] };
    const out = renderToStaticMarkup(createElement(NowBody, { run: { ...run, hints: { clashes: [{ file: "src/a.ts", taskIds: ["a", "b"] }], slow: [slow] } } }));
    expect(out).toContain("Cody and Remy are both changing src/a.ts");
    expect(out.match(/usually takes/g)).toHaveLength(1);
    expect(renderToStaticMarkup(createElement(NowBody, { run }))).not.toMatch(/changing|usually/);
  });
});
