import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { firstPlace, jumpTo, LOCATE_MAX_PAGES, locateImage, locateParam, parseLocate, placeNow, returnTo, revealTarget, type LocateTarget } from "../src/web/lib/chat.locate.ts";
import { focusedTopic, focusTopic } from "../src/web/lib/topic.focus.ts";

const target: LocateTarget = { kind: "user", uuid: "4b0cf840-1111-4222-8333-44445555aaaa" }; // test-only id

/** A chat whose target shows up once `foundAfter` earlier pages are loaded, and that has `pages` earlier pages in all. */
function fakeChat(foundAfter: number, pages: number) {
  let loaded = 0;
  const calls = { reveal: 0, settle: 0 };
  const deps = { reveal: async () => { calls.reveal++; return loaded >= foundAfter; }, settle: async () => { calls.settle++; } };
  const loadEarlier = async () => { if (loaded >= pages) return false; loaded++; return true; };
  return { deps, loadEarlier, calls, loaded: () => loaded };
}

describe("locate", () => {
  test("the link value round-trips, and junk is no target", () => {
    expect(parseLocate(locateParam(target))).toEqual(target);
    expect(parseLocate("tool:toolu_01")).toEqual({ kind: "tool", uuid: "toolu_01" });
    for (const bad of [null, "", "x:1", "user:", "user"]) expect(parseLocate(bad)).toBeNull();
  });
  test("an image already on the page is shown without loading anything", async () => {
    const c = fakeChat(0, 5);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(true);
    expect(c.loaded()).toBe(0);
  });
  test("loads earlier pages one at a time until the message is there", async () => {
    const c = fakeChat(3, 10);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(true);
    expect(c.loaded()).toBe(3);
    expect(c.calls).toEqual({ reveal: 4, settle: 3 });
  });
  test("stops at the start of the chat", async () => {
    const c = fakeChat(99, 2);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(false);
    expect(c.loaded()).toBe(2);
  });
  test(`gives up after ${LOCATE_MAX_PAGES} pages`, async () => {
    const c = fakeChat(999, 999);
    expect(await locateImage(target, c.loadEarlier, c.deps)).toBe(false);
    expect(c.loaded()).toBe(LOCATE_MAX_PAGES);
  });
});

describe("why a jump ended", () => {
  const never = { reveal: async () => false, settle: async () => {} };
  test("a page that could not be fetched is not a message that is gone", async () => {
    expect(await locateImage(target, async () => "failed", never)).toBe("failed");
  });
  test("a jump replaced by a newer one stops without loading on", async () => {
    let stale = false, loads = 0;
    const load = async () => { loads++; stale = true; return true; };
    expect(await locateImage(target, load, { ...never, stale: () => stale })).toBe("stopped");
    expect(loads).toBe(1);
  });
});

// A stand-in for the chat page: rows 100 px high in a scroll box whose top is at 50.
interface FakeRow { id: string; mid?: string; text: string; marked: string[]; focused: boolean; scrolled: number; parts?: Record<number, FakeRow> }
let rows: FakeRow[] = [];
const box = { scrollTop: 0, getBoundingClientRect: () => ({ top: 50 }) };
const elOf = (r: FakeRow): Record<string, unknown> & { id: string } => {
  const top = () => 50 + rows.indexOf(r) * 100 - box.scrollTop;
  return {
    querySelectorAll: (sel: string) => Object.entries(r.parts ?? {}).filter(([task]) => sel.includes(`[data-topic="${task}"]`)).map(([, p]) => elOf(p)),
    id: `msg-${r.id}`, row: r, tabIndex: 0,
    getAttribute: (n: string) => (n === "data-mid" ? r.mid ?? null : null),
    getBoundingClientRect: () => ({ top: top(), bottom: top() + 100 }),
    closest: () => box,
    classList: { add: (c: string) => void r.marked.push(c), remove: () => {} },
    scrollIntoView: () => { r.scrolled++; box.scrollTop = rows.indexOf(r) * 100; },
    focus: () => { r.focused = true; },
  };
};
const row = (id: string, text: string, mid?: string): FakeRow => ({ id, text, mid, marked: [], focused: false, scrolled: 0 });
const page = (...of: [id: string, text: string, mid?: string][]) => { rows = of.map((a) => row(...a)); box.scrollTop = 0; };
const older = (id: string, text: string) => { rows.unshift(row(id, text)); box.scrollTop += 100; };
const landed = () => rows.filter((r) => r.focused).map((r) => r.id);
const settle = async () => {};
const deps = { reveal: revealTarget, settle };
const to = (id: string, words = ""): LocateTarget => ({ kind: "msg", id, words });
const none = async () => false;

describe("jump to the message replied to", () => {
  const before = { document: globalThis.document, raf: globalThis.requestAnimationFrame, NodeFilter: globalThis.NodeFilter };
  beforeAll(() => {
    globalThis.requestAnimationFrame = (f) => { f(0); return 0; };
    globalThis.NodeFilter = { SHOW_TEXT: 4 } as typeof NodeFilter;
    globalThis.document = {
      querySelectorAll: () => rows.map(elOf),
      getElementById: (id: string) => rows.map(elOf).find((e) => e.id === id) ?? null,
      createTreeWalker: (el: { row: FakeRow }) => { let done = false; return { nextNode: () => (done ? null : (done = true, { nodeValue: el.row.text, parentElement: elOf(el.row) })) }; },
      createRange: () => { const r = { startContainer: null as unknown, setStart: (n: unknown) => { r.startContainer = n; }, setEnd: () => {} }; return r; },
    } as unknown as Document;
  });
  afterAll(() => { globalThis.document = before.document; globalThis.requestAnimationFrame = before.raf; globalThis.NodeFilter = before.NodeFilter; });

  test("the link keeps the id and the quote", () => {
    const t = to("msg_01Ab", "two\nlines / more");
    expect(parseLocate(locateParam(t))).toEqual(t);
    expect(parseLocate("msg:msg_01Ab")).toEqual(to("msg_01Ab"));
    expect(parseLocate("msg:a b")).toBeNull();
  });

  test("a loaded row is found by id or mid, focused and marked, without loading", async () => {
    page(["u1", "ship it"], ["a1", "shipped", "msg_1"]);
    expect(await jumpTo(to("msg_1"), "c", none, deps)).toBe(true);
    expect(landed()).toEqual(["a1"]);
    expect(rows[1]!.marked).toContain("ring-2");
    page(["u1", "ship it"]);
    expect(await jumpTo(to("u1"), "c", none, deps)).toBe(true);
    expect(landed()).toEqual(["u1"]);
  });

  test("an unloaded row loads earlier pages until it is there, past the image limit", async () => {
    page(["u9", "later"]);
    let loaded = 0;
    const load = async () => { loaded++; older(loaded === LOCATE_MAX_PAGES + 5 ? "u1" : `p${loaded}`, "old words"); return true; };
    expect(await jumpTo(to("u1"), "c", load, deps)).toBe(true);
    expect(loaded).toBe(LOCATE_MAX_PAGES + 5);
    expect(landed()).toEqual(["u1"]);
  });

  test("an unknown id is never guessed by words, and nothing moves", async () => {
    page(["u1", "ship it"], ["a1", "ship it", "msg_1"]);
    expect(await jumpTo(to("gone", "ship it"), "c", none, deps)).toBe(false);
    expect([box.scrollTop, landed(), rows.flatMap((r) => r.marked), rows.map((r) => r.scrolled)]).toEqual([0, [], [], [0, 0]]);
  });

  test("of rows sharing a mid, the one holding the quote wins, else the first", async () => {
    page(["a1", "I will look.", "msg_1"], ["a2", "The build is green.", "msg_1"]);
    await jumpTo(to("msg_1", "build is green…"), "c", none, deps);
    expect(landed()).toEqual(["a2"]);
    page(["a1", "I will look.", "msg_1"], ["a2", "The build is green.", "msg_1"]);
    await jumpTo(to("msg_1", "not on the page"), "c", none, deps);
    expect(landed()).toEqual(["a1"]);
  });

  test("a reply to one task's part lands on that part, though another part says the same words", async () => {
    const target: LocateTarget = { kind: "msg", id: "a1", words: "All tests pass.", task: 2 };
    expect(parseLocate(locateParam(target))).toEqual(target);
    const report = () => { page(["a1", "All tests pass. All tests pass."]); return (rows[0]!.parts = { 1: row("p1", "All tests pass."), 2: row("p2", "All tests pass.") }); };
    let parts = report();
    expect(await jumpTo(target, "c", none, deps)).toBe(true);
    expect([parts[1]!.focused, parts[2]!.focused, landed()]).toEqual([false, true, []]);
    parts = report();
    await jumpTo({ ...target, words: "since changed" }, "c", none, deps);
    expect([parts[1]!.focused, parts[2]!.focused]).toEqual([false, true]);
    // The page no longer draws a part for that task: the message itself.
    report();
    await jumpTo({ ...target, task: 9 }, "c", none, deps);
    expect(landed()).toEqual(["a1"]);
  });

  test("the quote is found by the words as drawn, not by its markdown", async () => {
    page(["a1", "I will look.", "msg_1"], ["a2", "Changes Click the device main", "msg_1"]);
    await jumpTo(to("msg_1", "## Changes\n- **Click the device** `main`…"), "c", none, deps);
    expect(landed()).toEqual(["a2"]);
    page(["a1", "I will look.", "msg_1"], ["a2", "const a = 1;", "msg_1"]);
    await jumpTo(to("msg_1", "```ts\nconst a = 1;\n```"), "c", none, deps);
    expect(landed()).toEqual(["a2"]);
  });

  test("focus stays in a box he is writing in", async () => {
    const doc = document as unknown as { activeElement: unknown };
    for (const holds of [{ tagName: "TEXTAREA" }, { tagName: "INPUT" }, { tagName: "DIV", isContentEditable: true }]) {
      doc.activeElement = holds;
      page(["u1", "ship it"]);
      expect(await jumpTo(to("u1"), "c", none, deps)).toBe(true);
      await returnTo({ chat: "c", row: "msg-u1", top: 0 }, settle);
      expect(landed()).toEqual([]);
    }
    doc.activeElement = { tagName: "BUTTON" };
    await jumpTo(to("u1"), "c", none, deps);
    expect(landed()).toEqual(["u1"]);
    doc.activeElement = null;
  });

  test("the task filter is cleared first, as it hides rows", async () => {
    focusTopic("c", 7);
    page(["u1", "ship it"]);
    await jumpTo(to("u1"), "c", none, deps);
    expect(focusedTopic("c")).toBeNull();
  });

  test("the way back returns to the row and offset he was at, after one jump or two", async () => {
    page(["u1", "one"], ["u2", "two"], ["u3", "three"], ["u4", "four"], ["u5", "five"]);
    box.scrollTop = 330;
    const start = placeNow("c")!;
    expect(start).toEqual({ chat: "c", row: "msg-u4", top: -30 });
    await jumpTo(to("u2"), "c", none, deps);
    await returnTo(firstPlace(null, start), settle);
    expect(box.scrollTop).toBe(330);
    expect(rows[3]!.focused).toBe(true);
    await jumpTo(to("u2"), "c", none, deps);
    let held = firstPlace(null, start);
    const second = placeNow("c")!;
    await jumpTo(to("u1"), "c", none, deps);
    held = firstPlace(held, second);
    expect(held).toBe(start);
    older("u0", "zero"); // an earlier page came in meanwhile
    await returnTo(held, settle);
    expect(box.scrollTop).toBe(430);
  });

  test("a place kept for another chat is not reused", () => {
    const here = { chat: "b", row: "msg-u1", top: 0 };
    expect(firstPlace({ chat: "a", row: "msg-u9", top: 3 }, here)).toBe(here);
  });
});
