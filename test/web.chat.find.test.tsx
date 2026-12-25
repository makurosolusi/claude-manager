// The page side of finding and moving between chats: opening at a found message, the reading place, the next waiting chat, a request asked before.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HitLine } from "../src/web/components/chat.hit.line.tsx";
import { PeekText } from "../src/web/components/chat.peek.tsx";
import { SimilarLine } from "../src/web/components/request.similar.tsx";
import { ChatsFound } from "../src/web/components/workspace.chats.found.tsx";
import { FOUND_MAX_PAGES, locateImage, locateParam, parseLocate, type LocateTarget } from "../src/web/lib/chat.locate.ts";
import { nextWaiting, waitingChats } from "../src/web/lib/chat.next.ts";
import { comesBack, placeOf, placeTop, readPlace, savePlace, type ChatPlace } from "../src/web/lib/chat.place.ts";
import { readingText,type ChatFound, type ChatHit } from "../src/web/lib/chat.search.client.ts";
import { similarRequest, type PastRequest } from "../src/web/lib/request.similar.ts";

// test-only fixtures
const said: LocateTarget = { kind: "said", message: "4b0cf840-1111-4222-8333-44445555aaaa", near: "u-1", words: "tombol simpan 50%" };
const hit: ChatHit = { session: "s1", chat: "s1", message: "a1", near: null, role: "assistant", title: "Halaman <b>masuk</b>", root: "/w/t", project: "t", at: "2026-12-20T08:00:00Z", line: "<i>tombol</i> simpan", marks: [[3, 9]], archived: true };

describe("opening a chat at a found message", () => {
  test("the link value round-trips, with and without a message before it", () => {
    expect(parseLocate(locateParam(said))).toEqual(said);
    expect(parseLocate(locateParam({ ...said, near: null }))).toEqual({ ...said, near: null });
    for (const bad of ["said:", "said:x", "said://y", "said:a/b/"]) expect(parseLocate(bad)).toBeNull();
  });
  test("it reads far further back than for an image, and still stops", async () => {
    let pages = 0;
    expect(await locateImage(said, async () => { pages++; return true; }, { reveal: async () => false, settle: async () => {} })).toBe(false);
    expect(pages).toBe(FOUND_MAX_PAGES);
  });
});

describe("the sidebar's results", () => {
  const show = (found: Partial<ChatFound>, titles = false) => renderToStaticMarkup(createElement(ChatsFound, { query: "tombol", titles, names: {}, onOpen: () => {}, found: { hits: [], busy: false, reading: false, failed: false, ...found } }));
  test("a hit is plain text with its word marked, says it is archived, and links to its message", () => {
    const html = show({ hits: [hit] });
    expect(html).toContain("&lt;i&gt;<mark");
    expect(html).toContain("Halaman &lt;b&gt;masuk");
    expect(html).toContain("Archived");
    expect(html).toContain("locate=said");
    expect(html).toContain("Search everywhere");
  });
  test("never \"nothing matches\" while the chats are still being read, or the search failed", () => {
    expect(show({ reading: true })).toContain(readingText());
    for (const f of [{ reading: true }, { failed: true }, { busy: true }]) expect(show(f)).not.toContain("Nothing here matches");
    expect(show({})).toContain("Nothing here matches");
    expect(show({}, true)).not.toContain("Nothing here matches"); // a title matched above
  });
  test("HitLine keeps the text whole", () => {
    expect(renderToStaticMarkup(createElement(HitLine, { line: "abc def", marks: [[0, 3], [4, 7]] })).replace(/<[^>]*>/g, "")).toBe("abc def");
  });
});

describe("the place he last read", () => {
  /** Rows of 100 px, the box's top at 50 and scrolled by `scrollTop`. */
  const page = (scrollTop: number, n = 20) => {
    const box = { scrollTop, scrollHeight: n * 100, clientHeight: 400, getBoundingClientRect: () => ({ top: 50, bottom: 450 }) as DOMRect };
    const rows = Array.from({ length: n }, (_, i) => ({ id: `msg-${i}`, getBoundingClientRect: () => ({ top: 50 + i * 100 - scrollTop, bottom: 150 + i * 100 - scrollTop }) as DOMRect }));
    return { box, rows, byId: (id: string) => rows.find((r) => r.id === id) ?? null };
  };
  test("comes back to the same line, also when newer rows were added or the top row has another id now", () => {
    const was = page(730);
    const place = placeOf(was.box, was.rows, "m1")!;
    expect(place.rows[0]).toEqual(["msg-7", -30]);
    const now = page(0, 30);
    expect(placeTop(place, now.box, now.byId)).toBe(730);
    expect(placeTop(place, now.box, (id) => (id === "msg-7" ? null : now.byId(id)))).toBe(730);
    expect(placeTop(place, now.box, () => null)).toBeNull();
  });
  test("a place that is the end by now is no place", () => {
    const was = page(1500);
    expect(placeTop(placeOf(was.box, was.rows, null)!, page(0).box, page(0).byId)).toBe(1500);
    expect(placeTop(placeOf(was.box, was.rows, null)!, page(0, 19).box, page(0, 19).byId)).toBeNull();
  });
  test("a link to a message and a new unread answer go first; the answer he was in the middle of does not", () => {
    const place: ChatPlace = { rows: [["msg-1", 0]], answer: "m1" };
    expect(comesBack(place, { linked: false, unread: false, answer: "m2" })).toBe(true);
    expect(comesBack(place, { linked: true, unread: false, answer: "m2" })).toBe(false);
    expect(comesBack(place, { linked: false, unread: true, answer: "m2" })).toBe(false);
    expect(comesBack(place, { linked: false, unread: true, answer: "m1" })).toBe(true);
    expect(comesBack(null, { linked: false, unread: false, answer: null })).toBe(false);
  });
  test("with its row already on the page the view stands there before the first paint, and his own scroll wins after (T-1526)", async () => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "chat.place.probe.ts")], { stdout: "pipe", stderr: "inherit" });
    const out = JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1)!);
    expect(out).toEqual({ first: { top: 480, atBottom: false, unseen: 0 }, afterHisScroll: 900 });
  });
  test("is kept per chat; junk and blocked storage read as none", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    const place: ChatPlace = { rows: [["msg-1", 4]], answer: null };
    savePlace("a", place, store);
    expect([readPlace("a", store), readPlace("b", store)]).toEqual([place, null]);
    savePlace("a", null, store);
    expect(m.size).toBe(0);
    m.set("cm-chat-place:a", '{"rows":3}');
    expect(readPlace("a", store)).toBeNull();
    expect(readPlace("a", { ...store, getItem: () => { throw new Error("blocked"); } })).toBeNull();
  });
});

test("the next waiting chat: longest waiting first, each once, around the list, never the one he is in", () => {
  const chats = waitingChats([{ managerId: "b", at: 2 }, { managerId: "a", at: 1 }, { managerId: "b", at: 3 }, { managerId: null, at: 0 }]);
  expect(chats).toEqual(["a", "b"]);
  expect([nextWaiting(chats, "a"), nextWaiting(chats, "b"), nextWaiting(chats, "x"), nextWaiting(["a"], "a"), nextWaiting([], "a")]).toEqual(["b", "a", "a", undefined, undefined]);
});

describe("asked before", () => {
  const NOW = Date.parse("2026-12-20T08:00:00Z");
  const req = (id: number, title: string, over: Partial<PastRequest> = {}): PastRequest => ({ id, title, status: "todo", kind: "request", doneAt: null, updatedAt: NOW, managerId: "m1", ...over });
  const TITLE = "Tambah tombol simpan di halaman pembayaran";
  test("names the one that says the same", () => {
    expect(similarRequest("tolong tambah tombol simpan di halaman pembayaran ya", [req(1, "Ganti warna logo halaman depan"), req(2, TITLE)], NOW)?.id).toBe(2);
    expect(similarRequest("tambah tombol simpan pembayaran", [req(2, TITLE, { status: "done", doneAt: NOW - 86_400_000 })], NOW)?.id).toBe(2);
  });
  test("stays silent for a weak match, a short text, a command, an old one, a plain task and this chat's own", () => {
    for (const [text, r, chat] of [
      ["tombol di halaman depan hilang setelah pembaruan kemarin", req(2, TITLE)], ["tombol simpan", req(2, TITLE)], [`/review ${TITLE}`, req(2, TITLE)],
      [TITLE, req(2, TITLE, { status: "done", doneAt: NOW - 200 * 86_400_000 })], [TITLE, req(2, TITLE, { status: "cancelled" })], [TITLE, req(2, TITLE, { kind: null })], [TITLE, req(2, TITLE), "m1"],
    ] as [string, PastRequest, string?][]) expect([text, similarRequest(text, [r], NOW, chat)]).toEqual([text, null]);
  });
  test("the line has a way to open it and a way to wave it away", () => {
    const html = renderToStaticMarkup(createElement(SimilarLine, { request: { title: TITLE }, href: "#/x", onDismiss: () => {} }));
    for (const part of ["Looks like:", TITLE, 'href="#/x"', 'aria-label="Dismiss"']) expect(html).toContain(part);
  });
});

test("the peek says the state, then the last sentence and whose it is", () => {
  const html = renderToStaticMarkup(createElement(PeekText, { words: "Working", last: { role: "user", line: "Lanjut <b>" }, hint: "Judul\nMax" }));
  expect(html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")).toBe("|Working|You: |Lanjut &lt;b&gt;|Judul\nMax|");
});
