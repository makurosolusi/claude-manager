import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow, RequestState } from "../src/tasks/requests.types.ts";
import { acceptAll, type Notice } from "../src/web/components/requests.actions.tsx";
import { ROW_RULE } from "../src/web/components/smart.row.tsx";
import { RequestsView, useRequestsCard } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { dayOf, patchRequests, requestsState, resetRequests, searchKey, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { SMART_PAGE_ROWS } from "../src/web/components/requests.smart.list.tsx";
import { REQUEST_WORDS, sentenceText } from "../src/web/lib/requests.words.ts";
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
  row(1, "done"), row(2, "next"), row(3, "checking", { status: "review", yourCheck: true }), row(4, "working"),
  row(5, "next", { movedAt: NOW - 4 * DAY }), row(6, "waiting"), row(7, "kept"),
];
/** Three asked after all the others: they are the Newest, so the rest stand in their sections. */
const justAsked = () => [8, 9, 0].map((n) => row(n, "working", { askedAt: NOW - n }));
const NEWEST = ["Newest · 3", "item-0", "item-8", "item-9"];
const props = { project: "/p", hidePaths: true, readOnly: false, onAsk: () => {} };
const view = () => renderToStaticMarkup(createElement(RequestsView, props));
/** Section headings and row names, in the order they stand. */
const outline = (s: string) => s.match(/(?:Newest|Needs you|Left lying|Working now|Ready to check|Up next|Put off|Finished · Today) · \d+|item-\d/g) ?? []; // one digit: the still-time follows the name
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
  test("rows have the line of the Tasks card between them, in both orders, and no other gap", () => {
    load(all());
    const line = ROW_RULE.split(" ").filter((c) => c !== "relative").map((c) => c.replace("not-first:", "[&amp;_li[data-row]:not(:first-child)]:"));
    for (const mode of ["smart", "date"] as const) {
      setRequestsMode(mode);
      const html = view();
      expect(line.filter((c) => !html.includes(c))).toEqual([]);
      expect(html).toContain('<li data-row="T:4"');
    }
    setRequestsMode("smart");
    expect(view()).toMatch(/<ul id="[^"]*" class="flex min-w-0 flex-col">/);
  });
  test("is the default: sections in order with counts, Put off folded, Finished under its day", () => {
    load([...all(), ...justAsked()]);
    const html = view();
    expect(order(html)).toEqual([
      ...NEWEST, "Needs you · 1", "item-6", "Left lying · 1", "item-5", "Working now · 1", "item-4", "Ready to check · 1", "item-3",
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
    expect(box.textContent).toContain("Working now · 4");
    expect(box.textContent).not.toContain("Finished · Today");
    flushSync(() => press(box, "Next page"));
    expect(box.textContent).toContain("Working now · 4");
    expect(box.textContent).toContain("item-6");
    expect(box.textContent).toContain("Finished · Today · 1");
  });
  test("a host without movedAt shows no still-time and orders by the last write", () => {
    load([row(1, "next", { movedAt: undefined, updatedAt: NOW - 2 * DAY }), row(2, "working", { movedAt: undefined }), ...justAsked().map((r) => ({ ...r, movedAt: undefined }))]);
    const html = view();
    expect(order(html)).toEqual([...NEWEST, "Left lying · 1", "item-1", "Working now · 1", "item-2"]);
    expect(html).not.toContain("No movement for");
  });
  test("the switch goes to By date and back, for every place that shows the list", () => {
    load(all());
    const box = mount();
    flushSync(() => press(box, "By date"));
    expect(box.textContent).not.toContain("Needs you · 1");
    expect(box.textContent).toContain("Today · 7 requests");
    expect(view()).not.toContain('font-semibold">Ready to check<'); // no section heading; the chip has the same words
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

describe("what he asked last (T-1766)", () => {
  const HOUR = 3_600_000;
  const waiting = (n: number) => row(n, "waiting");
  const lying = (n: number) => row(n, "next", { movedAt: NOW - 4 * DAY });
  const asked = (n: number, ago: number, state: RequestState = "working") => row(n, state, { askedAt: NOW - ago });
  const pile = () => [waiting(1), waiting(2), lying(3), lying(4), lying(5), asked(6, 3 * HOUR), asked(7, 2 * HOUR), asked(8, HOUR)];

  test("stands on the card's first page, newest first, above what needs him", () => {
    load(pile());
    const text = mount(true).textContent!;
    expect(text).toMatch(/Newest · 3.*item-8.*item-7.*item-6.*Needs you · 2.*item-1/);
    expect(text.match(/item-8/g)!.length).toBe(text.match(/item-1/g)!.length); // once, not again under its own section
    expect(text).not.toContain("Working now · ");
  });

  test("a later message lifts an old request, even a finished one, and says so", () => {
    load([...pile(), row(9, "done", { askedAt: NOW - 9 * DAY, saidAt: NOW - 60_000 })]);
    const html = view();
    expect(list(html)).toMatch(/Newest · 3.*item-9.*You added to it .* · asked .*item-8.*item-7.*Needs you · 2/);
    expect(list(html)).not.toContain("Finished");
  });

  test("a pressed filter and a search show no Newest; the chips keep the full counts", () => {
    load(pile());
    expect(view()).toMatch(/Working <span[^>]*>3</);
    patchRequests("/p", { filter: "running" });
    expect(list(view())).toMatch(/^(?!.*Newest).*Working now · 3/);
    takePage(searchKey("/p", "item"), { days: [{ day: today, rows: pile(), talks: [] }], next: null, matched: 8 }, today);
    const found = renderToStaticMarkup(createElement(RequestsView, { ...props, search: { q: "item", field: null, button: null, clear: () => {}, close: () => {} } }));
    expect(list(found)).not.toContain("Newest");
  });

  test("while he points at the list a new request waits behind a button that brings it in on page 1", () => {
    load(pile());
    const box = mount(true);
    const proto = Object.getPrototypeOf(box) as { querySelector: () => unknown; matches?: () => boolean };
    const query = proto.querySelector;
    const media = globalThis.matchMedia;
    proto.querySelector = () => ({});
    proto.matches = () => false;
    globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof matchMedia;
    try {
      flushSync(() => press(box, "Next page"));
      flushSync(() => load([...pile(), asked(9, 0)]));
      expect(box.textContent).toContain("1 new request");
      expect(box.textContent).not.toContain("item-9");
      flushSync(() => press(box, "1 new request"));
      expect(box.textContent).toMatch(/Newest · 3.*item-9.*item-8.*item-7/);
      expect(box.textContent).not.toContain("1 new request");
    } finally { proto.querySelector = query; delete proto.matches; globalThis.matchMedia = media; }
  });
});

test("the card reads again when the host says work changed, not only at the next poll", async () => {
  const work: ((f: unknown) => void)[] = [];
  const socket = { you: "test#1", on: (e: string, fn: (f: unknown) => void) => { if (e === "work") work.push(fn); return () => {}; } } as unknown as ManagersSocket;
  const stop = subscribeNeeds(socket, () => {}, { fetch: () => Promise.resolve({ at: 1, count: 0, items: [], later: 0, partial: [], closed: [] }), doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} }, readOnly: () => false });
  let reads = 0;
  globalThis.fetch = (async (url: string) => {
    if (String(url).startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
    reads++;
    return Response.json({ days: [], next: null });
  }) as unknown as typeof fetch;
  const Card = () => useRequestsCard(true, undefined, props).body;
  try {
    root = createRoot(tinyBox());
    flushSync(() => root!.render(createElement(Card)));
    await Bun.sleep(30);
    expect(reads).toBe(1);
    work.forEach((fn) => fn({ managerIds: ["m1"] }));
    await Bun.sleep(30);
    expect(reads).toBe(2);
  } finally { stop(); }
});

describe("a step named like its request", () => {
  const title = "Fix the login page on the phone";
  const stuck = (what: string, over: Partial<RequestRow> = {}) => sentenceText(row(1, "stuck", { title, next: { who: "manager", what }, ...over }), "stuck");

  test("is not repeated: same, other case, or cut at the start", () => {
    for (const what of [title, `  ${title.toUpperCase()} `, "Fix the login page on…", "Fix the login page on the", `${title} and on the tablet`]) expect(stuck(what)).toBe("Stuck");
  });
  test("another step is named, a short word that only starts the title too", () => {
    expect(stuck("Run the tests")).toBe("Stuck: Run the tests");
    expect(stuck("Fix")).toBe("Stuck: Fix");
  });
  test("the same for waiting, working and still", () => {
    const say = REQUEST_WORDS().sentence;
    expect(sentenceText(row(1, "waiting", { title, next: { who: "owner", what: title } }), "waiting")).toBe(say.waiting(null));
    const started = { at: NOW, text: "x", tone: "info" as const, say: { key: "started" as const, who: "Cody", what: title } };
    expect(sentenceText(row(1, "working", { title, last: started }), "working")).toBe(say.working(null, null));
    expect(sentenceText(row(1, "next", { title, last: { at: NOW, text: title, tone: "info" } }), "still")).toBe(say.still(null));
  });
});

describe("the order in More", () => {
  test("is a marked menu below 40rem and a switch from there; one of the two is display none", () => {
    load(all());
    const html = view();
    expect(html).toMatch(/<div role="menu" aria-label="Order" class="[^"]*@\[40rem\]:hidden/);
    expect(html).toMatch(/<div role="group" aria-label="Order" class="[^"]*\bhidden\b[^"]*@\[40rem\]:flex/);
    expect(html.match(/role="menuitemradio" aria-checked="true"[^>]*>(?:(?!<\/button>).)*Smart<\/button>/g)).toHaveLength(1);
    expect(html.match(/role="menuitemradio" aria-checked="false"/g)).toHaveLength(1);
  });
  test("More is there for the order alone, and only below 40rem then", () => {
    load([row(1, "working")]);
    expect(view()).toMatch(/<button type="button" popoverTarget="[^"]*"[^>]*@\[40rem\]:hidden[^>]*>More<\/button>/i);
  });
});

describe("pages outside the card", () => {
  const many = () => Array.from({ length: SMART_PAGE_ROWS + 5 }, (_, i) => row(i + 1, "working", { movedAt: NOW - i }));
  const range = (box: { textContent: string | null }) => /\d+–\d+ of \d+/.exec(box.textContent ?? "")?.[0];

  test("twenty rows a page, and a filter starts at page 1", () => {
    load(many());
    const box = mount();
    expect(range(box)).toBe("1–20 of 25");
    flushSync(() => press(box, "Next page"));
    expect(range(box)).toBe("21–25 of 25");
    flushSync(() => patchRequests("/p", { filter: "running" }));
    expect(range(box)).toBe("1–20 of 25");
  });
  test("no pager while one page holds all", () => {
    load(all());
    expect(view()).not.toContain("Next page");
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
  const review = (n: number) => row(n, "checking", { status: "review", yourCheck: true });

  test("is not offered for work the manager checks", () => {
    load([row(1, "checking", { status: "review" }), ...justAsked()]);
    expect(view()).not.toContain("All done");
    flushSync(() => resetRequests());
    load([review(1), ...justAsked()]);
    expect(view()).toContain("All done");
  });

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
