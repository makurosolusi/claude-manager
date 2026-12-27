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
    expect(sentenceText(row({ queue }), "paused")).toBe("Started, waiting its turn to go on, 2 of 5");
    expect(sentenceText(row(), "paused")).toBe("Started, waiting its turn to go on");
    setCurrentLang("id");
    expect(sentenceText(turn, "turn")).toBe("Menunggu giliran, urutan 2 dari 5");
    expect(sentenceText(row({ queue }), "paused")).toBe("Sudah dimulai, menunggu giliran dilanjutkan, urutan 2 dari 5");
    expect(sentenceText(row(), "paused")).toBe("Sudah dimulai, menunggu giliran dilanjutkan");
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

const talksOf = (talks: TalkRow[]) => renderToStaticMarkup(createElement(Talks, { talks, ctx: { hidePaths: true, now: NOW, project: "/p", open: () => {} } }));

test("a question says its kept answer, masked; without one that none is kept, with the way to the chat while it is there", () => {
  const q = (id: number, over: Partial<TalkRow> = {}): TalkRow => ({ id, managerId: "m1", at: NOW, text: "Why?", uuid: `u${id}`, chatOpen: true, ...over });
  const answered = talksOf([q(1, { answer: "In /Users/someone/secret/a.ts" })]);
  expect(answered).toContain("<p>Answered: ");
  expect(answered).not.toContain("/Users/someone");
  expect(answered).not.toContain("<a ");
  const open = talksOf([q(2)]);
  expect(open).toMatch(/<p>No answer is kept here <a href="#\/workspace\?chat=m1&amp;locate=user%3Au2" class="[^"]*max-sm:min-h-11[^"]*">Open in chat<\/a><\/p>/);
  for (const gone of [q(3, { chatOpen: false }), q(4, { uuid: undefined, chatOpen: undefined })]) expect(talksOf([gone])).toContain("<p>No answer is kept here</p>");
  setCurrentLang("id");
  expect(talksOf([q(1, { answer: "Ya" })])).toContain("Dijawab: Ya");
  expect(talksOf([q(2)])).toContain("Jawabannya tidak tersimpan di sini <a ");
  expect(talksOf([q(2)])).toContain(">Buka di chat</a>");
});

describe("how a request ended", () => {
  const dropped = (stopped: RequestRow["stopped"], result: string | null = "dropped") => row({ state: "cancelled", status: "cancelled", closedAt: NOW, stopped, result });
  const said = (r: RequestRow) => sentenceText(r, "cancelled");

  test("a cancelled row says who dropped it and why", () => {
    expect(said(dropped({ by: "manager", why: "not needed" }))).toBe("Dropped by the manager: not needed");
    expect(said(dropped({ by: "manager", why: "not needed" }, "The page covers it"))).toBe("Dropped by the manager: The page covers it");
    expect(said(dropped({ by: "manager" }))).toBe("Dropped by the manager, no reason was noted");
    expect(said(dropped({ by: "owner" }, "dropped_by_you"))).toBe("Dropped by you");
    expect(said(dropped({ by: "owner", why: "changed my mind" }))).toBe("Dropped by you: changed my mind");
    expect(said(dropped({ by: "host" }))).toBe("Dropped");
    expect(said(dropped({ by: "host", why: "too old" }))).toBe("Dropped: too old");
    expect(said(dropped(undefined))).toBe("Dropped");
    setCurrentLang("id");
    expect(said(dropped({ by: "manager" }))).toBe("Dihentikan oleh manager, alasannya tidak dicatat");
    expect(said(dropped({ by: "owner" }))).toBe("Dihentikan oleh Anda");
    expect(said(dropped({ by: "host", why: "lama" }))).toBe("Dihentikan: lama");
  });

  test("the heading and the pager count done and dropped apart", () => {
    const closed = (n: number, state: "done" | "cancelled") => row({ key: `T:${n}`, id: n, title: `closed ${n}`, state, status: state, askedAt: NOW - 1000, closedAt: NOW });
    const five = [1, 2, 3].map((n) => closed(n, "done")).concat([4, 5].map((n) => closed(n, "cancelled")));
    // The three he wrote about last stand above the sections: here they are not the closed ones.
    const newest = [101, 102, 103].map((n) => row({ key: `T:${n}`, id: n }));
    const text = (p: RequestsPage) => view({ ...p, days: p.days.map((d) => ({ ...d, rows: [...newest, ...d.rows] })) }).replace(/<[^>]*>/g, "");
    expect(text(page(five))).toContain("Closed · Today · 3 done · 2 dropped");
    resetRequests();
    expect(text(page(five.slice(3)))).toContain("Closed · Today · 2 dropped");
    resetRequests();
    setCurrentLang("id");
    expect(text(page(five))).toContain("Ditutup · Hari ini · 3 selesai · 2 dihentikan");
    const many = Array.from({ length: 25 }, (_, i) => closed(i + 1, i < 20 ? "done" : "cancelled"));
    resetRequests();
    expect(text(page(many))).toContain("1–20 dari 28 · 20 selesai · 5 dihentikan");
  });

  test("a message not noted yet says so, lying for a day in the danger tone", () => {
    const fresh = row({ key: "M:1", id: null, state: "received", status: null, movedAt: NOW });
    expect(rowFacts(fresh, NOW, true).sentence).toMatchObject({ text: "Just came in, the manager has not noted it yet", tone: "neutral" });
    expect(rowFacts(fresh, NOW + 2 * 86_400_000, true).sentence).toMatchObject({ text: "Just came in, the manager has not noted it yet", tone: "danger" });
    setCurrentLang("id");
    expect(rowFacts(fresh, NOW, true).sentence.text).toBe("Baru masuk, manager belum mencatatnya");
  });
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
