import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import { JourneyTimeline } from "../src/web/components/journey.timeline.view.tsx";
import { NeedsSection } from "../src/web/components/needs.list.tsx";
import type { CardSearch } from "../src/web/components/search.results.tsx";
import { DockCard } from "../src/web/components/workspace.dock.cards.tsx";
import { CardMenu } from "../src/web/components/workspace.dock.menu.tsx";
import { WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const AT = Date.parse("2026-12-20T12:00:00Z"); // test-only
const board: Board = {
  managerId: "m1", at: AT, now: [], debt: [], card: null, topics: [],
  steps: [{ id: "T-3", text: "fix the header", state: "next", createdAt: AT }, { id: "T-4", text: "paint the footer", state: "next", createdAt: AT }],
} as unknown as Board;
const found = (q: string): CardSearch => ({ q, button: null, field: null, clear: () => {}, close: () => {} });

describe("the header button of a dock card", () => {
  const card = (collapsed: boolean, tool?: string) => renderToStaticMarkup(createElement(DockCard, {
    id: "work", title: "Tasks", collapsed, onToggle: () => {}, menu: createElement(CardMenu, { id: "work", title: "Tasks", expand: [{ title: "Tasks", open: () => {} }] }), tool: tool && createElement("button", null, tool), children: "BODY",
  }));

  test("sits in the title bar before the menu with Expand, not in the card's body", () => {
    const html = card(false, "FIND");
    const head = html.slice(html.indexOf("</details>"));
    expect(head.indexOf("FIND")).toBeGreaterThan(0);
    expect(head.indexOf("FIND")).toBeLessThan(head.indexOf("Expand Tasks"));
    expect(html.slice(0, html.indexOf("</details>"))).not.toContain("FIND");
  });

  test("a closed search adds nothing to the body", () => {
    const body = (search?: CardSearch) => renderToStaticMarkup(createElement(WorkBody, { board, search }));
    expect(body(found(""))).toBe(body());
  });
});

describe("Needs you while the Tasks page searches", () => {
  let stop = () => {};
  const item = (id: number, title: string): NeedItem => ({ key: `k${id}`, keys: [`k${id}`], kind: "crash", at: AT, managerId: null, taskId: id, title, tone: "warning", canSnooze: false });
  beforeAll(async () => {
    const view: NeedsView = { items: [item(7, "stopped chat"), item(8, "waiting answer")], count: 2, at: AT, partial: [], closed: [], later: 0 } as unknown as NeedsView;
    stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
      fetch: async () => view, readOnly: () => false,
      doc: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
    });
    await new Promise((r) => setTimeout(r, 0));
  });
  afterAll(() => stop());
  const block = (q: string) => renderToStaticMarkup(createElement(NeedsSection, { readOnly: true, q }));

  test("shows only the items matching by title or number, and no block when none do", () => {
    expect(block("")).toContain("waiting answer");
    expect(block("stopped")).toContain("stopped chat");
    expect(block("stopped")).not.toContain("waiting answer");
    expect(block("t8")).toContain("waiting answer");
    expect(block("t8")).not.toContain("stopped chat");
    expect(block("nowhere")).toBe("");
  });
});

describe("the Tasks card's count", () => {
  let restore = () => {};
  const realFetch = globalThis.fetch;
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(() => { restore(); globalThis.fetch = realFetch; });

  test("says how many match, or that nothing does", async () => {
    globalThis.fetch = (async () => Response.json({ items: [], next: null })) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    const show = async (q: string) => {
      flushSync(() => root.render(createElement(WorkBody, { board, search: found(q) })));
      await new Promise((r) => setTimeout(r, 10));
      flushSync(() => {});
      return markupOf(box);
    };
    expect(await show("header")).toContain("1 match");
    expect(await show("nowhere")).toContain("Nothing matches");
    flushSync(() => root.unmount());
    // React still has work queued that reads `window`.
    await new Promise((r) => setTimeout(r, 0));
  });

  test("an open task the host finds by more than its title is shown", async () => {
    globalThis.fetch = (async (url: string) => Response.json({
      items: new URL(String(url), "http://x").searchParams.get("status")?.includes("todo") ?[{ id: 4, title: "paint the footer", status: "todo" }] : [], next: null,
    })) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(WorkBody, { board, search: found("logo") })));
    await new Promise((r) => setTimeout(r, 10));
    flushSync(() => {});
    expect(markupOf(box)).toContain("1 match");
    expect(markupOf(box)).toContain("paint the footer");
    flushSync(() => root.unmount());
    await new Promise((r) => setTimeout(r, 0));
  });
});

describe("the timeline while searching", () => {
  let restore = () => {};
  const realFetch = globalThis.fetch;
  let proto: { getBoundingClientRect: () => { width: number } };
  let realRect: () => { width: number };
  beforeAll(() => {
    restore = installTinyDom();
    proto = Object.getPrototypeOf(tinyBox());
    realRect = proto.getBoundingClientRect;
    proto.getBoundingClientRect = () => ({ width: 320 });
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 20));
    proto.getBoundingClientRect = realRect;
    restore();
    globalThis.fetch = realFetch;
  });

  test("asks the host, shows what it found by any field, and a late older answer changes nothing", async () => {
    const row = (id: number, title: string) => ({ id, title, state: "working", status: "in_progress", askedAt: AT, closedAt: null, pieces: [], marks: [], managerId: null, steps: [], moreSteps: 0 });
    let late = () => {};
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/api/session")) return Response.json({ write: true, token: "t" });
      const q = new URL(String(url), "http://x").searchParams.get("q");
      const rows = q === "slow" ? [row(1, "older answer")] : [row(2, "paint the footer")];
      if (q === "slow") await new Promise<void>((r) => { late = r; });
      return Response.json({ place: { root: "/p", name: "p" }, rows, next: "1:2", knownFrom: null, counts: { open: 200, done: 0, cancelled: 0 }, matched: 130 });
    }) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    const show = async (q: string) => {
      flushSync(() => root.render(createElement(JourneyTimeline, { project: "/p", kind: "requests", range: { scale: "day", at: null }, onRange: () => {}, hidePaths: false, q })));
      await new Promise((r) => setTimeout(r, 10));
      flushSync(() => {});
      return markupOf(box);
    };
    await show("slow");
    await show("logo");
    late();
    const html = await show("logo");
    expect(html).toContain("paint the footer");
    expect(html).toContain("130 matches");
    expect(html).not.toContain("older answer");
    flushSync(() => root.unmount());
  });
});
