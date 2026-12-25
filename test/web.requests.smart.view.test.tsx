import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow, RequestState } from "../src/tasks/requests.types.ts";
import { acceptAll, type Notice } from "../src/web/components/requests.actions.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, patchRequests, requestsState, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { REQUEST_WORDS } from "../src/web/lib/requests.words.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1510: "My requests" in the smart order.

const NOW = Date.now();
const DAY = 86_400_000;
const today = dayOf(NOW);
const row = (n: number, state: RequestState, over: Partial<RequestRow> = {}): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `item-${n}`, label: null, state, status: "in_progress",
  askedAt: NOW - DAY, updatedAt: NOW, movedAt: NOW, closedAt: state === "done" || state === "cancelled" ? NOW : null,
  done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const load = (rows: RequestRow[]) => takePage("/p", { days: [{ day: today, rows, talks: [] }], next: null }, today);
const all = () => [
  row(1, "done"), row(2, "next"), row(3, "checking", { status: "review" }), row(4, "working"),
  row(5, "next", { movedAt: NOW - 4 * DAY }), row(6, "waiting"), row(7, "kept"),
];
const props = { project: "/p", hidePaths: true, readOnly: false, onAsk: () => {} };
const view = () => renderToStaticMarkup(createElement(RequestsView, props));
/** Section headings and row names, in the order they stand. */
const outline = (s: string) => s.match(/(?:Needs you|Left lying|Working now|Ready to check|Up next|Put off|Finished · Today) · \d+|item-\d/g) ?? []; // one digit: the still-time follows the name
/** Text of the list only: the head repeats the section names. */
const list = (html: string) => html.slice(html.indexOf("<ul")).replace(/<[^>]*>/g, "");
const order = (html: string) => [...new Set(outline(list(html)))];

const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus = () => {};
});
afterAll(async () => {
  await Bun.sleep(20);
  delete (Object.getPrototypeOf(tinyBox()) as { focus?: () => void }).focus;
  restore();
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});
function mount(scroll?: boolean) {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(RequestsView, { ...props, scroll })));
  return box;
}

describe("the smart order", () => {
  test("is the default: sections in order with counts, Put off folded, Finished under its day", () => {
    load(all());
    const html = view();
    expect(order(html)).toEqual([
      "Needs you · 1", "item-6", "Left lying · 1", "item-5", "Working now · 1", "item-4", "Ready to check · 1", "item-3",
      "Up next · 1", "item-2", "Put off · 1", "Finished · Today · 1", "item-1",
    ]);
    expect(html).toContain(">No movement for 4 days</span>");
    expect(html).toContain("All done");
  });
  test("opening Put off shows its rows in their place", () => {
    load(all());
    patchRequests("/p", { heldOpen: true });
    expect(order(view())).toContain("item-7");
  });
  test("the card pages five rows and repeats the heading; Finished waits for its turn", () => {
    load([...Array.from({ length: 7 }, (_, i) => row(i + 1, "working", { movedAt: NOW - i })), row(8, "done")]);
    const box = mount(true);
    expect(box.textContent).toContain("Working now · 7");
    expect(box.textContent).not.toContain("Finished · Today");
    flushSync(() => press(box, "Next page"));
    expect(box.textContent).toContain("Working now · 7");
    expect(box.textContent).toContain("item-6");
    expect(box.textContent).toContain("Finished · Today · 1");
  });
  test("a host without movedAt shows no still-time and orders by the last write", () => {
    load([row(1, "next", { movedAt: undefined, updatedAt: NOW - 2 * DAY }), row(2, "working", { movedAt: undefined })]);
    const html = view();
    expect(order(html)).toEqual(["Left lying · 1", "item-1", "Working now · 1", "item-2"]);
    expect(html).not.toContain("No movement for");
  });
  test("the switch goes to By date and back, for every place that shows the list", () => {
    load(all());
    const box = mount();
    flushSync(() => press(box, "By date"));
    expect(box.textContent).not.toContain("Needs you · 1");
    expect(box.textContent).toContain("Today · 7 requests");
    expect(view()).not.toContain("Ready to check");
    flushSync(() => press(box, "Smart"));
    expect(box.textContent).toContain("Needs you · 1");
  });
  test("a row is put off from its menu, to a day of his own too", () => {
    load([row(1, "working")]);
    const html = view();
    for (const name of ["Put off Tomorrow: item-1", "Next week: item-1"]) expect(html).toContain(name);
    const box = mount();
    const t = REQUEST_WORDS();
    flushSync(() => press(box, t.actOn(t.pickDate, "item-1")));
    expect(markupOf(box)).toContain("Pick a date<INPUT"); // the form has replaced the row's actions
  });
  test("a filter keeps the sections; Put off chosen is not folded", () => {
    load(all());
    patchRequests("/p", { filter: "held" });
    expect(order(view())).toEqual(["Put off · 1", "item-7"]);
  });
});

describe("All done", () => {
  /** Accepts every task but `refused`; `posts` holds what was asked. */
  function serve(refused: number) {
    const posts: [number, string][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "tok", write: true }); // test-only token
      if (init?.method !== "POST") return Response.json({ days: [{ day: today, rows: [], talks: [] }], next: null });
      const id = Number(/(\d+)\/decide/.exec(url)![1]);
      const { act } = JSON.parse(String(init.body)) as { act: string };
      posts.push([id, act]);
      return id === refused ? Response.json({ error: "no" }, { status: 409 }) : Response.json({ task: { id, status: "done" }, decision: null, finishing: 0 });
    }) as unknown as typeof fetch;
    return posts;
  }
  const review = (n: number) => row(n, "checking", { status: "review" });

  test("accepts each, says what failed, and one Undo takes back those accepted", async () => {
    load([review(1), review(2), review(3)]);
    const posts = serve(2);
    const said: Notice[] = [];
    await acceptAll("/p", requestsState("/p").days[0]!.rows, (n) => said.push(n));
    expect(posts.map((p) => p[0])).toEqual([1, 2, 3]);
    expect(said.at(-1)!.text).toBe("Closed 2 as done. 1 could not be closed.");
    posts.length = 0;
    said.at(-1)!.undo!();
    await Bun.sleep(20);
    expect(posts.map((p) => p[0])).toEqual([1, 3]);
    expect(said.at(-1)!.text).toBe("Undone.");
  });
  test("is offered only in the smart order, to one who may write", () => {
    load([review(1)]);
    expect(renderToStaticMarkup(createElement(RequestsView, { ...props, readOnly: true }))).not.toContain("All done");
    setRequestsMode("date");
    expect(view()).not.toContain("All done");
  });
});
