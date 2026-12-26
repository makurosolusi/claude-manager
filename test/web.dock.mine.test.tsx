// T-1662: Tasks and My requests are one block with two tabs and a progress bar.
import { describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { mineCard, progressOf } from "../src/web/components/workspace.dock.mine.tsx";

// test-only fixtures
let mounted: string[] = [];
const Body = ({ name }: { name: string }) => (mounted.push(name), createElement("p", null, `body of ${name}`));
const part = (name: string, over: Partial<CardView> = {}, facts: Partial<CardView["facts"]> = {}): CardView => ({ facts: { content: true, ...facts }, meta: `${name} meta`, body: createElement(Body, { name }), ...over });
const journey = (over: Partial<Journey> = {}) => ({ requestId: 1, title: "Login page", state: "working", done: 3, total: 6, ...over }) as Journey;
const draw = (card: CardView) => {
  mounted = [];
  return renderToStaticMarkup(createElement(Fragment, null, card.body));
};

describe("My work", () => {
  test("My requests with news is the first tab shown, and the hidden body is not mounted", () => {
    const out = draw(mineCard(part("tasks"), part("requests")));
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-label="My work"');
    expect(out).toMatch(/aria-selected="true"[^>]*>Your requests</);
    expect(mounted).toEqual(["requests"]);
    expect(out).not.toContain("body of tasks");
  });
  test("quiet or empty requests leave Tasks open", () => {
    for (const facts of [{ still: true }, { content: false }]) {
      draw(mineCard(part("tasks"), part("requests", {}, facts)));
      expect(mounted).toEqual(["tasks"]);
    }
  });
  test("one part alone has no tabs", () => {
    for (const card of [mineCard(part("tasks")), mineCard(undefined, part("requests"))]) expect(draw(card)).not.toContain('role="tab');
    expect(mineCard(part("tasks")).meta).toBe("tasks meta");
    expect(mineCard().facts.content).toBe(false);
  });
  test("tab numbers, the block's number, and the active part's search button", () => {
    const work = part("tasks", { count: { n: 5, one: "task", many: "tasks" }, tool: "search tasks" });
    const card = mineCard(work, part("requests", { tool: "search requests" }));
    expect(card.count).toEqual(work.count);
    const out = draw(card);
    expect(out).toContain(">5</span>");
    expect(out).toContain("search requests");
    expect(out).not.toContain("search tasks");
  });
  test("an unfinished request shows 3 of 6 with a bar, in both languages; none shows no bar", () => {
    const card = mineCard(part("tasks"), { ...part("requests"), journeys: [journey()] });
    expect(card.meta).toBe("Login page · 3 of 6");
    const out = draw(card);
    expect(out).toContain('aria-valuenow="3"');
    expect(out).toContain("width:50%");
    setCurrentLang("id");
    try {
      expect(mineCard(part("tasks"), { ...part("requests"), journeys: [journey()] }).meta).toBe("Login page · 3 dari 6");
    } finally {
      setCurrentLang("en");
    }
    const empty = mineCard(part("tasks"), part("requests"));
    expect(empty.meta).toBe("requests meta · tasks meta");
    expect(draw(empty)).not.toContain("progressbar");
  });
  test("the bar is of the request being worked on; finished, held and single-step ones have none", () => {
    expect(progressOf([journey({ requestId: 1, state: "waiting" }), journey({ requestId: 2 })])?.requestId).toBe(2);
    expect(progressOf([journey({ state: "done" }), journey({ held: { until: null } }), journey({ total: 1, done: 0 }), journey({ done: 6 })])).toBeUndefined();
  });
  test("a part that failed or still loads is said by the block", () => {
    const fail = { offline: false, message: "500" };
    expect(mineCard(part("tasks", {}, { still: true }), part("requests", {}, { fail, okAt: 5 })).facts).toMatchObject({ content: true, still: false, fail, okAt: 5 });
    expect(mineCard(part("tasks"), part("requests", {}, { loading: true })).facts.loading).toBe(true);
  });
});
