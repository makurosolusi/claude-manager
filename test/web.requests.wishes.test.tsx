import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { rowFacts } from "../src/web/components/requests.row.tsx";
import { etaText } from "../src/web/lib/workspace.journey.ts";
import type { RequestDetail, RequestRow, RequestsPage, TalkRow } from "../src/tasks/requests.types.ts";
import type { Wish } from "../src/tasks/tasks.wishes.ts";
import { WishList } from "../src/web/components/requests.details.tsx";
import { Talks } from "../src/web/components/requests.day.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { smartOrder } from "../src/web/lib/requests.smart.ts";
import { ALL_PROJECTS, dayOf, patchRequests, resetRequests, searchKey, setRequestsMode, takeOlder, takePage } from "../src/web/lib/requests.store.ts";
import { sentenceText } from "../src/web/lib/requests.words.ts";
import { installTinyDom, pressOpener, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.now();
const today = dayOf(NOW);
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add a login page", label: null, state: "working", status: "in_progress",
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 3, total: 7, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const wish = (n: number, over: Partial<Wish> = {}): Wish => ({ n, text: `wish ${n}`, state: "open", note: null, at: null, by: null, ...over });
const page = (rows: RequestRow[], over: Partial<RequestsPage> = {}): RequestsPage => ({ days: [{ day: today, rows, talks: [] }], next: null, ...over });
const render = (project = "/p") => renderToStaticMarkup(createElement(RequestsView, { project, hidePaths: true, readOnly: true }));
const view = (p: RequestsPage, project = "/p") => { takePage(project, p, today); return render(project); };
afterEach(() => { resetRequests(); setCurrentLang("en"); });

describe("the row", () => {
  test("an open request with wishes counts them instead of the steps", () => {
    const html = view(page([row({ wishes: { done: 2, total: 4 } })]));
    expect(html).toContain("2 of 4 done");
    expect(html).not.toContain("3 of 7");
    setCurrentLang("id");
    expect(render()).toContain("2 dari 4 selesai");
  });

  test("the time left stays beside the wishes", () => {
    const working = row({ wishes: { done: 2, total: 4 } });
    const journeys = [{ requestId: 1, eta: { minMin: 10, maxMin: 10, partial: false } } as Journey];
    const facts = () => rowFacts(working, NOW, true, journeys).progress!.text;
    expect(facts()).toBe(`2 of 4 done · ${etaText(journeys[0]!.eta)}`);
    setCurrentLang("id");
    expect(facts()).toBe(`2 dari 4 selesai · ${etaText(journeys[0]!.eta)}`);
    expect(rowFacts(working, NOW, true).progress!.text).toBe("2 dari 4 selesai");
  });

  test("without wishes, or closed, as before", () => {
    const old = view(page([row()]));
    expect(old).toContain("3 of 7 steps");
    expect(old).not.toContain("undefined");
    setCurrentLang("id");
    expect(render()).toContain("3 dari 7 langkah");
    setCurrentLang("en");
    const closed = view(page([row({ state: "done", status: "done", closedAt: NOW, wishes: { done: 2, total: 4 } })]));
    expect(closed).not.toContain("2 of 4");
  });

  test("its place in line is said only while it waits its turn", () => {
    const queue = { pos: 2, of: 5 };
    const turn = row({ state: "next", status: "todo", queue });
    expect(sentenceText(turn, "turn")).toBe("Waiting its turn, 2 of 5");
    expect(sentenceText(row({ state: "next" }), "turn")).toBe("Waiting its turn");
    expect(sentenceText(row({ queue }), "paused")).toBe("Paused, 2 of 5");
    expect(sentenceText(row(), "paused")).toBe("Paused");
    setCurrentLang("id");
    expect(sentenceText(turn, "turn")).toBe("Menunggu giliran, urutan 2 dari 5");
    expect(sentenceText(row({ queue }), "paused")).toBe("Dijeda, urutan 2 dari 5");
    expect(sentenceText(row(), "paused")).toBe("Dijeda");
  });

  test("up next puts work in progress first, then priority, age and id", () => {
    const next = (id: number, over: Partial<RequestRow>) => row({ key: `T:${id}`, id, state: "next", status: "todo", movedAt: NOW, priority: 2, ...over });
    const rows = [next(4, { askedAt: NOW - 100 }), next(3, { askedAt: NOW - 200 }), next(2, { askedAt: NOW - 200 }), next(1, { status: "in_progress" })];
    expect(smartOrder(rows, NOW).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
});

describe("the wishes in the details", () => {
  const list = (wishes: Wish[], title = "Add a login page") => renderToStaticMarkup(createElement(WishList, { wishes, title, hidePaths: true }));

  test("each one with its state, text and note; dropped ones muted, not struck out", () => {
    const html = list([wish(1), wish(2, { state: "done", note: "in the app" }), wish(3, { state: "dropped" }), wish(4, { state: "moved" })]);
    for (const word of ["What you want from it", "Open: ", "Done: ", "Dropped: ", "Moved: ", "wish 4", "in the app"]) expect(html).toContain(word);
    expect(html).toContain('<p class="text-muted-foreground">wish 3</p>');
    expect(html).not.toContain("line-through");
    setCurrentLang("id");
    for (const word of ["Yang Anda inginkan", "Belum: ", "Selesai: ", "Tidak dikerjakan: ", "Dipindah: "]) expect(list([wish(1), wish(2, { state: "done" }), wish(3, { state: "dropped" }), wish(4, { state: "moved" })])).toContain(word);
  });

  test("none, or one that only says the title, is no section", () => {
    expect(list([])).toBe("");
    expect(list([wish(1, { text: "add a login page!" })])).toBe("");
    expect(list([wish(1, { text: "Also a logout button" })])).toContain("logout");
  });

  test("long unbroken words may wrap, and paths are masked", () => {
    const html = list([wish(1, { text: "x".repeat(200), note: "y".repeat(200) }), wish(2, { text: "Read /Users/someone/secret/a.ts", note: "See /Users/someone/secret/b.ts" })]);
    expect(html).toContain("min-w-0 flex-1 break-words");
    expect(html).not.toContain("/Users/someone");
  });
});

test("a question shows its kept answer, masked; without one nothing is added", () => {
  const talks: TalkRow[] = [{ id: 1, managerId: "m1", at: NOW, text: "Where is it?", answer: "In /Users/someone/secret/a.ts" }, { id: 2, managerId: "m1", at: NOW, text: "Why?" }];
  const html = renderToStaticMarkup(createElement(Talks, { talks, ctx: { hidePaths: true, now: NOW, project: "/p", open: () => {} } }));
  expect(html).toContain("a.ts</p>");
  expect(html).not.toContain("/Users/someone");
  expect(html.match(/<p>/g)).toHaveLength(1);
});

describe("what else is open", () => {
  const beside = { tasks: 6, material: 219 };

  test("one line under the list, with the way to Tasks", () => {
    const html = view(page([row()], { beside }), ALL_PROJECTS);
    expect(html).toContain('Also open in <a href="#/tasks"');
    expect(html).toContain("</a>: 6 other tasks, 219 documents and notes");
    setCurrentLang("id");
    expect(render(ALL_PROJECTS)).toContain("</a>: 6 tugas lain, 219 dokumen dan catatan");
  });

  test("singular, a part of zero left out, and no line without any", () => {
    expect(view(page([row()], { beside: { tasks: 1, material: 1 } }))).toContain("1 other task, 1 document or note");
    const material = view(page([row()], { beside: { tasks: 0, material: 3 } }));
    expect(material).toContain("</a>: 3 documents and notes");
    expect(material).not.toContain("other task");
    expect(view(page([row()], { beside: { tasks: 0, material: 0 } }))).not.toContain("Also open");
    expect(view(page([row()]))).not.toContain("Also open");
  });

  test("kept over an older page; gone in a search or under a filter, back after", () => {
    takePage("/p", page([row()], { beside, next: "n" }), today);
    takeOlder("/p", { days: [{ day: "2020-01-01", rows: [row({ key: "T:2", id: 2 })], talks: [] }], next: null }, today);
    expect(render()).toContain("Also open");
    const found = searchKey("/p", "login");
    takePage(found, page([row()]), today);
    expect(render(found)).not.toContain("Also open");
    expect(render()).toContain("Also open");
    patchRequests("/p", { filter: "running" });
    expect(render()).not.toContain("Also open");
  });
});

describe("in the opened request", () => {
  let restore = () => {};
  let unstub = () => {};
  let root: Root | null = null;
  const realFetch = globalThis.fetch;
  beforeAll(() => { restore = installTinyDom(); unstub = stubDialog(); });
  afterAll(async () => { await Bun.sleep(20); unstub(); restore(); });
  afterEach(() => { flushSync(() => root?.unmount()); root = null; resetSession(); globalThis.fetch = realFetch; });

  test("they stand right after what he asked, also on a done request", async () => {
    const detail: RequestDetail = {
      messages: [{ managerId: "m1", at: NOW, text: "said-first" }],
      wishes: [wish(1, { state: "done", note: "note-one" }), wish(2, { state: "done" })],
      decisions: [{ act: "continue", by: "owner", at: NOW, why: "why-last" }],
      journey: { requestId: 1, title: "Add a login page", asked: "", askedAt: NOW, state: "done", done: 0, total: 0, eta: null, waiting: [], events: [], updatedAt: NOW, steps: [] },
    };
    globalThis.fetch = (async (url: string) => Response.json(url.startsWith("/api/session") ? { token: "tok" } : detail)) as unknown as typeof fetch; // test-only token
    setRequestsMode("date");
    takePage("/p", page([row({ state: "done", status: "done", closedAt: NOW })]), today);
    patchRequests("/p", { opened: { [today]: true } });
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(<RequestsView project="/p" hidePaths readOnly />));
    flushSync(() => pressOpener(box, "Add a login page"));
    await new Promise((r) => setTimeout(r, 20));
    flushSync(() => {});
    const text = box.textContent!;
    const at = ["said-first", "wish 1", "note-one", "wish 2", "why-last"].map((word) => text.indexOf(word));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});
