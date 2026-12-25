import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { RequestRow, RequestState, RequestsPage } from "../src/tasks/requests.types.ts";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { cardEntries } from "../src/web/components/workspace.dock.requests.paged.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { chooseFilter } from "../src/web/lib/requests.filter.ts";
import { dayOf, patchRequests, requestsState, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: the Requests card pages one flat list.

const NOW = Date.now();
const DAY = 86_400_000;
const today = dayOf(NOW);
const name = (n: number) => `item-${String(n).padStart(2, "0")}`;
const row = (n: number, state: RequestState = "done", daysAgo = 0): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: name(n), label: null, state, status: "in_progress",
  askedAt: NOW - daysAgo * DAY, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
});
const day = (daysAgo: number, rows: RequestRow[], talks: RequestsPage["days"][number]["talks"] = []) => ({ day: dayOf(NOW - daysAgo * DAY), rows, talks });
const rowsOf = (from: number, n: number, daysAgo = 0) => Array.from({ length: n }, (_, i) => row(from + i, "done", daysAgo));
const load = (page: Partial<RequestsPage> = {}) => takePage("/p", { days: [day(0, rowsOf(1, 12))], next: null, ...page }, today);

const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | null = null;
let box: HTMLElement;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => setRequestsMode("date")); // these are the By date pages; web.requests.smart.view covers Smart
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});

const settle = () => new Promise((r) => setTimeout(r, 20));
function mount() {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: true, scroll: true })));
}
/** The numbers of the rows on screen, in order. */
const shown = () => [...new Set([...box.textContent!.matchAll(/item-(\d\d)/g)].map((m) => Number(m[1])))];
const next = async () => { flushSync(() => press(box, "Next page")); await settle(); flushSync(() => {}); };

/** Answers each older page from `pages` in turn; "fail" is a lost connection. */
function serveOlder(pages: (RequestsPage | "fail")[]): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url.startsWith("/api/session")) return Response.json({ token: "tok" }); // test-only token
    asked.push(url);
    const page = pages.shift();
    if (!page || page === "fail") throw new TypeError("Failed to fetch");
    return Response.json(page);
  }) as unknown as typeof fetch;
  return asked;
}

describe("the Requests card in pages", () => {
  test("12 requests: five and the pager, Next shows others, a poll keeps the page", async () => {
    load();
    mount();
    expect(shown()).toEqual([1, 2, 3, 4, 5]);
    expect(box.textContent).toContain("1–5 of 12");
    expect(box.textContent).not.toContain("of 12+");
    await next();
    expect(shown()).toEqual([6, 7, 8, 9, 10]);
    flushSync(() => load());
    expect(shown()).toEqual([6, 7, 8, 9, 10]);
  });

  test("today first, then what is still open from earlier days under its own label, then the days; never twice", () => {
    const stale = [row(8, "working", 1), row(9, "done", 1)];
    load({ days: [day(0, rowsOf(1, 2)), day(1, stale)], openEarlier: [row(8, "working", 1), row(20, "waiting", 30)] });
    expect(cardEntries(requestsState("/p")).map((e) => [e.list === "earlier", e.row!.id])).toEqual([[false, 1], [false, 2], [true, 8], [true, 20], [false, 9]]);
    mount();
    expect(shown()).toEqual([1, 2, 8, 20, 9]);
    expect(box.textContent).toMatch(/Today.*2 still open from earlier days.*Yesterday/);
    expect(box.textContent).not.toContain("of 5");
  });

  test("without requests today it starts with what is still open", () => {
    load({ days: [day(0, [], [{ id: 1, managerId: "m1", at: NOW, text: "hi." }]), day(1, [row(8, "working", 1), row(9, "done", 1)])] });
    expect(cardEntries(requestsState("/p")).map((e) => e.row?.id ?? null)).toEqual([8, null, 9]);
  });

  test("a day heading counts the whole day, not only this page, and wraps", () => {
    load({ days: [day(0, [...rowsOf(1, 11), row(12, "working")])] });
    mount();
    expect(box.textContent).toContain("Today · 12 requests · 11 done · 1 running");
    expect(markupOf(box)).toMatch(/<H3 class="[^"]*break-words/);
  });

  /** Page one with row 5 open; `look` says what the page knows of the owner. */
  function reading(look: { hover: boolean; focus: boolean }) {
    load({ days: [day(0, rowsOf(1, 7))] });
    mount();
    const proto = Object.getPrototypeOf(box) as { querySelector: () => unknown; matches?: () => boolean };
    const query = proto.querySelector;
    const media = globalThis.matchMedia;
    proto.querySelector = () => (look.focus ? {} : null);
    proto.matches = () => false;
    globalThis.matchMedia = (() => ({ matches: look.hover })) as unknown as typeof matchMedia;
    return () => { proto.querySelector = query; delete proto.matches; globalThis.matchMedia = media; };
  }
  const poll = (...first: RequestRow[]) => flushSync(() => load({ days: [day(0, [...first, ...rowsOf(1, 7)])] }));

  test("a new request does not push the row he types in off the page; once he left, it shows", () => {
    const look = { hover: true, focus: true };
    const restore = reading(look);
    try {
      flushSync(() => patchRequests("/p", { openRow: `${today}:T:5` }));
      poll(row(50));
      expect(shown()).toEqual([1, 2, 3, 4, 5]);
      expect(box.textContent).toContain("1–5 of 8");
      look.focus = false;
      poll(row(50), row(51));
      expect(shown()).toEqual([50, 51, 1, 2, 3]);
    } finally { restore(); }
  });

  test("on a touch screen the page goes with the open row", () => {
    const restore = reading({ hover: false, focus: false });
    try {
      flushSync(() => patchRequests("/p", { openRow: `${today}:T:5` }));
      poll(row(50));
      expect(shown()).toEqual([5, 6, 7]);
      flushSync(() => press(box, "Previous page"));
      expect(shown()).toEqual([50, 1, 2, 3, 4]);
    } finally { restore(); }
  });

  test("a day's talks stay reachable under its last row, also a day with only talks; many are paged", () => {
    const talks = Array.from({ length: 12 }, (_, i) => ({ id: i, managerId: "m1", at: NOW, text: `talk-${i}.` }));
    load({ days: [day(0, rowsOf(1, 2), talks), day(1, [], talks.slice(0, 1))] });
    mount();
    for (const s of ["12 questions and talks", "talk-4.", "1–5 of 12", "Yesterday", "1 question or talk"]) expect(box.textContent).toContain(s);
    expect(box.textContent).not.toContain("talk-5.");
    flushSync(() => press(box, "Next page"));
    expect(box.textContent).toContain("talk-5.");
  });

  test("older ones on the server: of N+, Next at the end reads them and moves on; a second click waits", async () => {
    load({ days: [day(0, rowsOf(1, 5))], next: "100" });
    const asked = serveOlder([{ days: [day(1, rowsOf(6, 4, 1))], next: null }]);
    mount();
    expect(box.textContent).toContain("1–5 of 5+");
    flushSync(() => press(box, "Next page"));
    flushSync(() => press(box, "Next page"));
    expect(box.textContent).toContain("Loading…");
    await settle();
    flushSync(() => {});
    expect(asked).toHaveLength(1);
    expect(shown()).toEqual([6, 7, 8, 9]);
    expect(box.textContent).toContain("6–9 of 9");
  });

  test("a page of rows already above is read past", async () => {
    load({ days: [day(0, rowsOf(1, 4))], openEarlier: [row(30, "working", 9)], next: "100" });
    const asked = serveOlder([{ days: [day(9, [row(30, "working", 9)])], next: "90" }, { days: [day(10, rowsOf(31, 1, 10))], next: null }]);
    mount();
    await next();
    expect(asked).toHaveLength(2);
    expect(shown()).toEqual([31]);
  });

  test("a failed load leaves the page; nothing new and none left stays on the last page", async () => {
    load({ days: [day(0, rowsOf(1, 7))], next: "100" });
    serveOlder(["fail", { days: [], next: null }]);
    mount();
    await next();
    expect(shown()).toEqual([6, 7]);
    expect(box.textContent).toContain("Couldn't load your requests.");
    await next();
    expect(shown()).toEqual([6, 7]);
    expect(box.textContent).toContain("6–7 of 7");
    expect(box.textContent).not.toContain("of 7+");
  });

  test("8 loaded: page 2 is read full before it shows, and Next skips no row", async () => {
    load({ days: [day(0, rowsOf(1, 8))], next: "100" });
    serveOlder([{ days: [day(1, rowsOf(9, 7, 1))], next: null }]);
    mount();
    await next();
    expect(shown()).toEqual([6, 7, 8, 9, 10]);
    await next();
    expect(shown()).toEqual([11, 12, 13, 14, 15]);
  });

  test("8 loaded, the read fails: the rows there are show; the next try fills that page in place", async () => {
    load({ days: [day(0, rowsOf(1, 8))], next: "100" });
    serveOlder(["fail", { days: [day(1, rowsOf(9, 7, 1))], next: null }]);
    mount();
    await next();
    expect(shown()).toEqual([6, 7, 8]);
    await next();
    expect(shown()).toEqual([6, 7, 8, 9, 10]);
  });

  test("Previous while older ones are read: he is not pulled forward", async () => {
    load({ days: [day(0, rowsOf(1, 10))], next: "100" });
    serveOlder([{ days: [day(1, rowsOf(11, 5, 1))], next: null }]);
    mount();
    await next();
    flushSync(() => press(box, "Next page"));
    flushSync(() => press(box, "Previous page"));
    await settle();
    flushSync(() => {});
    expect(shown()).toEqual([1, 2, 3, 4, 5]);
    expect(box.textContent).toContain("1–5 of 15");
  });

  test("another filter starts at page 1", async () => {
    load({ days: [day(0, rowsOf(1, 12))] });
    mount();
    await next();
    flushSync(() => chooseFilter("/p", "done"));
    expect(shown()).toEqual([1, 2, 3, 4, 5]);
  });

  test("the Undo line stays over a page change", async () => {
    const twelve = day(0, Array.from({ length: 12 }, (_, i) => row(i + 1, "working")));
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
      if (init?.method !== "POST") return Response.json({ days: [twelve], next: null });
      return Response.json({ task: { id: 1, status: "cancelled" }, decision: null, finishing: 0 });
    }) as unknown as typeof fetch;
    takePage("/p", { days: [twelve], next: null }, today);
    const stack = tinyBox();
    const byId = document.getElementById;
    const proto = Object.getPrototypeOf(stack) as { focus?: () => void };
    proto.focus = () => {};
    document.getElementById = () => stack;
    try {
      box = tinyBox();
      root = createRoot(box);
      flushSync(() => root!.render(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false, scroll: true })));
      await settle();
      flushSync(() => {});
      flushSync(() => press(box, "Drop"));
      await settle();
      flushSync(() => {});
      expect(stack.textContent).toContain("Undo");
      await next();
      expect(stack.textContent).toContain("Undo");
      flushSync(() => root!.unmount());
      root = null;
    } finally {
      document.getElementById = byId;
      delete proto.focus;
    }
  });
});
