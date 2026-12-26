import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { RequestCard } from "../src/board/request.card.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { HoverCard, resetLinkCache, type HoverData } from "../src/web/components/hover.card.body.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const HREF = "https://news.test/a";
let asked: string[] = [];
let answer: (full: boolean) => Response;
const fake = async (url: unknown) => {
  const at = new URL(String(url), "http://localhost");
  if (at.pathname === "/api/files/exists") {
    return Response.json({ files: Object.fromEntries(at.searchParams.getAll("path").map((p) => [p, { real: p, size: 1, preview: "text", dir: false }])) });
  }
  if (at.pathname !== "/api/links/card") return Response.json({ token: "t", local: true });
  asked.push(at.searchParams.get("page") === "0" ? "quick" : "full");
  return answer(at.searchParams.get("page") !== "0");
};
const titled = (full: boolean) => Response.json({ url: HREF, site: "news.test", from: full ? "page" : "address", ...(full ? { title: "Prices rise", description: "A short quote." } : {}) });

const data: HoverData = { session: "s1", root: "/p", hidePaths: false, cards: [], unreadSince: undefined, workers: [] };

/** A stand-in for the pointed-at element. */
function target(attrs: Record<string, string>, text = "the report") {
  const has = new Map(Object.entries(attrs));
  const rect = { top: 300, bottom: 320, left: 40, right: 140 };
  return {
    has, textContent: text, isConnected: true,
    getAttribute: (k: string) => has.get(k) ?? null, setAttribute: (k: string, v: string) => void has.set(k, v), removeAttribute: (k: string) => void has.delete(k),
    getBoundingClientRect: () => rect, getClientRects: () => [rect], closest: () => null,
  };
}

describe("the hover card", () => {
  const realFetch = globalThis.fetch;
  let restore = () => {};
  let box: HTMLElement;
  let root: Root;
  beforeAll(() => {
    restore = installTinyDom();
    globalThis.fetch = fake as unknown as typeof fetch;
  });
  afterAll(async () => {
    await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
    globalThis.fetch = realFetch;
    restore();
  });
  beforeEach(() => { asked = []; answer = titled; resetLinkCache(); box = tinyBox(); root = createRoot(box); });
  afterEach(() => flushSync(() => root.unmount()));

  const draw = async (el: ReturnType<typeof target>, more: Partial<HoverData> = {}) => {
    const noop = () => {};
    flushSync(() => root.render(createElement(HoverCard, { target: el as unknown as HTMLElement, data: { ...data, ...more }, cardRef: { current: null }, onStay: noop, onLeave: noop, onGone: noop })));
    await Bun.sleep(10);
    return markupOf(box);
  };

  test("a link: asks without the page first, then with it, and fills in", async () => {
    const card = await draw(target({ href: HREF }));
    expect(asked).toEqual(["quick", "full"]);
    for (const part of ['role="tooltip"', "news.test", "Prices rise", "A short quote.", HREF]) expect(card).toContain(part);
  });

  test("the answer is kept per address", async () => {
    await draw(target({ href: HREF }));
    flushSync(() => root.render(null));
    await draw(target({ href: HREF }));
    expect(asked).toEqual(["quick", "full"]);
  });

  test("a missing endpoint shows site and address and says nothing", async () => {
    answer = () => new Response("no", { status: 404 });
    const card = await draw(target({ href: HREF }));
    expect(card).toContain("news.test");
    expect(card).toContain(HREF);
    expect(card).not.toContain("404");
  });

  test("a link that reads as its address gets no card until a title is known", async () => {
    answer = () => Response.json({ url: HREF, site: "news.test", from: "address" });
    const el = target({ href: HREF, title: "x" }, "news.test/a");
    expect(await draw(el)).toBe("");
    expect(el.has.get("title")).toBe("x");
  });

  test("the native title is blanked while the card is open, then restored", async () => {
    const el = target({ href: HREF, title: "Open it" });
    await draw(el);
    expect(el.has.get("title")).toBe("");
    expect(el.has.has("aria-describedby")).toBe(true);
    flushSync(() => root.render(null));
    await Bun.sleep(5);
    expect(el.has.get("title")).toBe("Open it");
    expect(el.has.has("aria-describedby")).toBe(false);
  });

  test("the sources chip shows its rows with their cards filled in", async () => {
    const card = await draw(target({ "data-card": "sources", "data-card-value": JSON.stringify([{ label: "1", href: HREF }, { label: "2", href: "https://other.test/b" }]) }));
    expect(card).toContain("Prices rise");
    expect(card).toContain("https://other.test/b");
    expect(card).not.toContain('role="tooltip"');
  });

  test("a file link gets no card when its message already shows that preview; another file does", async () => {
    const message = { querySelectorAll: () => [{ getAttribute: () => "/p/shown.md" }] };
    const link = (path: string) => ({ ...target({ "data-card": "path", "data-card-value": path }), closest: () => message as unknown as null });
    const card = async (path: string) => {
      await draw(link(path));
      await Bun.sleep(60); // the path lookup is batched
      const html = markupOf(box);
      flushSync(() => root.render(null));
      return html;
    };
    expect(await card("/p/shown.md")).toBe("");
    expect(await card("/p/other.md")).toContain("Preview of");
  });

  test("a request and a helper are told from what the chat holds; unknown ones get no card", async () => {
    const worker = { taskId: "w1", type: "coder", description: "Fix the footer", status: "running", startedAt: "2026-12-26T01:00:00Z" } as WorkerView;
    expect(await draw(target({ "data-card": "helper", "data-card-value": "w1" }), { workers: [worker] })).toContain("Fix the footer");
    expect(await draw(target({ "data-card": "helper", "data-card-value": "w9" }), { workers: [worker] })).toBe("");
    const request = { row: { key: "T:7", id: 7, title: "Login page", state: "cancelled", askedAt: Date.now(), updatedAt: Date.now(), closedAt: Date.now(), result: null }, anchor: "u", runs: [], running: 0 } as unknown as RequestCard;
    expect(await draw(target({ "data-card": "topic", "data-card-value": "7" }), { cards: [request] })).toContain("Login page");
    expect(await draw(target({ "data-card": "topic", "data-card-value": "8" }), { cards: [request] })).toBe("");
  });
});
