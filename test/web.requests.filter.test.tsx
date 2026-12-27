import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow, RequestState, RequestsPage } from "../src/tasks/requests.types.ts";
import { dayCounts } from "../src/web/components/requests.day.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fateWord } from "../src/web/lib/message.fate.ts";
import { chooseFilter, fillFilter, filterCounts, inFilter, matches, shownRows } from "../src/web/lib/requests.filter.ts";
import { dayOf, patchRequests, requestsState, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { stateWord } from "../src/web/lib/requests.words.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.now();
const DAY = 86_400_000;
const today = dayOf(NOW);
const row = (n: number, state: RequestState, daysAgo = 0, over: Partial<RequestRow> = {}): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `Request ${n}`, label: null, state, status: "in_progress",
  askedAt: NOW - daysAgo * DAY, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const day = (daysAgo: number, rows: RequestRow[]) => ({ day: dayOf(NOW - daysAgo * DAY), rows, talks: [] });
const view = (scroll?: boolean) => renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false, onAsk: () => {}, scroll }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const settle = () => new Promise((r) => setTimeout(r, 20));
/** Done rows numbered from `from`, all on one day. */
const doneDay = (daysAgo: number, from: number, n: number) => day(daysAgo, Array.from({ length: n }, (_, i) => row(from + i, "done", daysAgo)));

const realFetch = globalThis.fetch;
let restore = () => {};
const elementProto = () => Object.getPrototypeOf(tinyBox()) as { focus?: () => void };
beforeAll(() => {
  restore = installTinyDom();
  elementProto().focus = () => {}; // the action menu focuses a button when it mounts
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still looks at `window` once after the last unmount
  delete elementProto().focus;
  restore();
});
let root: Root | null = null;
beforeEach(() => setRequestsMode("date")); // the filtered days; web.requests.smart.view covers Smart
afterEach(() => {
  root?.unmount();
  root = null;
  resetRequests(); resetSession(); setCurrentLang("en"); globalThis.fetch = realFetch;
});

/** Draws the list into a box that stays alive, for tests that press something. */
function mount(scroll?: boolean): HTMLElement {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false, scroll })));
  return box;
}
const session = () => Response.json({ token: "tok", write: true });

/** Answers each older page from `pages` in turn; "fail" is a lost connection. */
function serveOlder(pages: (RequestsPage | "fail")[]): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    asked.push(url);
    const page = pages.shift();
    if (!page || page === "fail") throw new TypeError("Failed to fetch");
    return Response.json(page);
  }) as unknown as typeof fetch;
  return asked;
}

const load = () => takePage("/p", {
  days: [day(0, [row(1, "working"), row(2, "done"), row(3, "checking", 0, { status: "review", yourCheck: true })]), day(1, [row(4, "next", 1), row(5, "kept", 1)])],
  openEarlier: [row(5, "kept", 1), row(6, "waiting", 30), row(7, "paused", 30)],
  closed: { done: 40, cancelled: 0 }, next: null,
}, today);

describe("counts and matching", () => {
  test("each request once, open groups from the rows, closed ones from the host", () => {
    load();
    expect(filterCounts(requestsState("/p"))).toEqual({ all: 7, needs: 1, lying: 0, running: 1, check: 1, next: 2, held: 1, done: 40, cancelled: 0 });
    takePage("/p", { days: [day(0, [row(2, "done")])], next: null }, today);
    expect(filterCounts(requestsState("/p")).done).toBe(1); // an older host sends no totals
  });
  test("a stale open row of an older day is not counted", () => {
    takePage("/p", { days: [day(0, [row(1, "working")]), day(3, [row(2, "stuck", 3), row(3, "done", 3)])], next: null }, today);
    takePage("/p", { days: [day(0, [row(1, "working")])], next: null }, today);
    expect(filterCounts(requestsState("/p"))).toMatchObject({ lying: 0, done: 1, all: 2 });
  });
  test("the groups", () => {
    const states: RequestState[] = ["next", "received", "paused", "later", "kept", "done", "cancelled", "working"];
    const of = (f: Parameters<typeof matches>[1]) => states.filter((state) => matches({ state }, f));
    expect(of("idle")).toEqual(["next", "received", "paused"]);
    expect(of("held")).toEqual(["later", "kept"]);
    expect(of("open")).toEqual(["next", "received", "paused", "later", "kept", "working"]);
  });
});

describe("the filtered view", () => {
  test("the full page shows every name with its count, none at zero; More holds only the order", () => {
    load();
    const out = view();
    expect(out).toContain('role="group" aria-label="Filter requests"');
    expect(text(out)).toStartWith("Needs you 1 Working 1 Ready to check 1 Up next 2 Put off 1 Done 40 More Order Smart By date Smart By date 4 still open from earlier days");
    expect(text(out)).not.toContain("Left lying");
    expect(out).toContain("@[40rem]:hidden");
    // The bar draws open ones only: five segments, none for the 40 done.
    const bar = out.match(/<div aria-hidden="true" class="[^"]*h-1 [^"]*">(.*?)<\/div>/)![1]!;
    expect(bar.match(/flex-grow:\d+/g)).toEqual(["flex-grow:1", "flex-grow:1", "flex-grow:1", "flex-grow:2", "flex-grow:1"]);
  });
  test("the card keeps four names, the rest under More", () => {
    load();
    expect(text(view(true))).toStartWith("Needs you 1 Working 1 Ready to check 1 More Up next 2 Put off 1 Done 40 Order");
  });
  test("a chosen filter keeps its chip pressed, also at zero", () => {
    load();
    chooseFilter("/p", "cancelled");
    patchRequests("/p", { closed: { done: 40, cancelled: 0 } });
    expect(view()).toMatch(/aria-pressed="true"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Dropped <span class="tabular-nums">0</);
  });
  test("a closed day says done and dropped apart", () => {
    expect(dayCounts([row(1, "done"), row(2, "done"), row(3, "cancelled")])).toEqual(["3 requests", "2 done", "1 dropped"]);
    expect(dayCounts([row(3, "cancelled")])).toEqual(["1 request", "1 dropped"]);
  });
  test("matches stand under their own day, earlier ones too, with no fold or talks", () => {
    load();
    chooseFilter("/p", "next");
    const seen = text(view());
    expect(seen).toContain("Yesterday · 1 request");
    expect(seen).toContain("Request 4");
    expect(seen).toContain("Request 7");
    expect(seen).not.toContain("Request 1");
    expect(seen).not.toContain("still open");
    expect(seen).not.toContain("Show older");
    expect(view()).not.toContain('aria-expanded="true"');
    chooseFilter("/p", "all");
    expect(text(view())).toContain("still open from earlier days");
  });
  test("a poll keeps the filter and the open row", () => {
    load();
    chooseFilter("/p", "running");
    load();
    expect(requestsState("/p").filter).toBe("running");
  });
  test("another filter starts the card's list at page 1; a refresh keeps the page", async () => {
    globalThis.fetch = (async () => session()) as unknown as typeof fetch;
    const twelve = () => takePage("/p", { days: [day(0, Array.from({ length: 12 }, (_, i) => row(i + 1, "working")))], closed: { done: 0, cancelled: 0 }, next: null }, today);
    twelve();
    const box = mount(true);
    await settle();
    flushSync(() => press(box, "Next page"));
    expect(box.textContent).toContain("6–10 of 12");
    flushSync(twelve);
    await settle();
    expect(box.textContent).toContain("6–10 of 12");
    flushSync(() => press(box, "Working 12"));
    await settle();
    expect(requestsState("/p").filter).toBe("running");
    expect(box.textContent).toContain("1–5 of 12");
  });
  test("when nothing matches: one line and Show all, the chosen filter stays", () => {
    load();
    chooseFilter("/p", "lying");
    const seen = text(view());
    expect(seen).toContain("Left lying 0");
    expect(seen).toContain("Nothing here right now. Show all");
    globalThis.fetch = (async () => session()) as unknown as typeof fetch;
    const box = mount();
    flushSync(() => press(box, "Show all"));
    expect(requestsState("/p").filter).toBe("all");
  });
  test("no chips while there are no requests", () => {
    takePage("/p", { days: [{ day: today, rows: [], talks: [{ id: 1, managerId: "m1", at: NOW, text: "hi" }] }], closed: { done: 0, cancelled: 0 }, next: null }, today);
    expect(view()).not.toContain('role="group"');
  });
  test("the Undo line stays when its row leaves the list", async () => {
    let dropped = false;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return session();
      if (init?.method !== "POST") return Response.json({ days: [day(0, [row(1, dropped ? "cancelled" : "working")])], next: null });
      dropped = true;
      return Response.json({ task: { id: 1, status: "cancelled" }, decision: null, finishing: 0 });
    }) as unknown as typeof fetch;
    takePage("/p", { days: [day(0, [row(1, "working")])], next: null }, today);
    chooseFilter("/p", "running");
    // Toasts are drawn outside the list, into the page's shared stack.
    const stack = tinyBox();
    const byId = document.getElementById;
    document.getElementById = () => stack;
    try {
      const box = mount();
      await settle();
      flushSync(() => press(box, "Drop"));
      await settle();
      flushSync(() => {});
      expect(box.textContent).toContain("Nothing here right now.");
      expect(stack.textContent).toContain("Undo");
      root!.unmount();
      root = null;
    } finally {
      document.getElementById = byId;
    }
  });
});

describe("older pages for done", () => {
  const first = () => takePage("/p", { days: [doneDay(0, 1, 2)], closed: { done: 30, cancelled: 0 }, next: "100" }, today);

  test("loads until ten more match, one page at a time", async () => {
    first();
    const asked = serveOlder([{ days: [doneDay(1, 10, 6)], next: "90" }, { days: [doneDay(2, 20, 6)], next: "80" }, { days: [doneDay(3, 30, 6)], next: "70" }]);
    chooseFilter("/p", "done");
    void fillFilter("/p", "done");
    await settle();
    expect(asked).toHaveLength(2);
    expect(shownRows(requestsState("/p"), "done")).toHaveLength(14);
    expect(text(view())).toContain("Show older");
  });
  test("stops on a failure and says so, without trying again", async () => {
    first();
    const asked = serveOlder(["fail", { days: [doneDay(1, 10, 6)], next: null }]);
    chooseFilter("/p", "done");
    await settle();
    expect(asked).toHaveLength(1);
    expect(text(view())).toContain("Show older Couldn&#x27;t load your requests.");
  });
  test("stops when he leaves the filter, and when all are loaded", async () => {
    first();
    const asked = serveOlder([{ days: [doneDay(1, 10, 1)], next: "90" }, { days: [doneDay(2, 20, 1)], next: "80" }]);
    chooseFilter("/p", "done");
    chooseFilter("/p", "all");
    await settle();
    expect(asked).toHaveLength(1);
    takePage("/p", { days: [doneDay(0, 1, 2)], closed: { done: 3, cancelled: 0 }, next: "100" }, today);
    chooseFilter("/p", "done");
    await settle();
    expect(asked).toHaveLength(1);
    expect(text(view())).not.toContain("Show older");
  });
});

describe("needs checking, not being checked", () => {
  test("the words in both languages and in the day counts", () => {
    const fate = () => fateWord({ state: "checking", at: NOW }, NOW, false);
    const review = (n: number) => row(n, "checking", 0, { status: "review", yourCheck: true });
    // A message's line stands in a chat that is there to check it.
    expect([stateWord(review(1)), fate()]).toEqual(["Needs checking", "Being checked"]);
    expect(dayCounts([review(1), row(2, "working")])).toEqual(["2 requests", "1 running", "1 needs checking"]);
    setCurrentLang("id");
    expect([stateWord(review(1)), fate()]).toEqual(["Perlu diperiksa", "Sedang diperiksa"]);
    expect(dayCounts([review(1)])).toEqual(["1 permintaan", "1 perlu diperiksa"]);
  });

  test("with a manager to check it: working, never to check", () => {
    const his = row(1, "checking", 0, { status: "review", yourCheck: true });
    const theirs = row(2, "checking", 0, { status: "review" });
    expect(stateWord(theirs)).toBe("Being checked");
    expect(dayCounts([theirs])).toEqual(["1 request", "1 running"]);
    expect([matches(theirs, "checking"), matches(theirs, "working"), matches(his, "checking")]).toEqual([false, true, true]);
    expect([inFilter(theirs, "check", NOW), inFilter(theirs, "running", NOW), inFilter(his, "check", NOW)]).toEqual([false, true, true]);
    setCurrentLang("id");
    expect(stateWord(theirs)).toBe("Sedang diperiksa");
  });
});
