import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import { useNeedsCard } from "../src/web/components/needs.list.tsx";
import { NeedsPeek } from "../src/web/components/needs.peek.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { Pager, usePager, useReadingPager } from "../src/web/components/pager.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1146: "Needs you" turns pages instead of growing down the column.

const names = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `r${from + i}`);

describe("a list in pages", () => {
  let restore = (): void => undefined;
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(async () => { await Bun.sleep(20); restore(); });
  let box: HTMLElement;
  let root: Root;
  beforeEach(() => { box = tinyBox(); root = createRoot(box); });
  afterEach(() => flushSync(() => root.unmount()));
  function List({ items }: { items: readonly string[] }) {
    const p = usePager(items, 4);
    return <div><i>{p.visible.join(" ")}</i><Pager {...p.pager} label="Rows" /></div>;
  }
  const draw = (items: readonly string[]) => flushSync(() => root.render(<List items={items} />));
  const seen = () => box.textContent!.replace(/(Previous|Next) page/g, "").trim();

  test("four a page, with where he is; the ends do nothing", () => {
    draw(names(13));
    expect(seen()).toBe("r1 r2 r3 r41–4 of 13");
    flushSync(() => press(box, "Previous page"));
    expect(seen()).toBe("r1 r2 r3 r41–4 of 13");
    for (let i = 0; i < 5; i++) flushSync(() => press(box, "Next page"));
    expect(seen()).toBe("r1313–13 of 13");
  });
  test("an answered row leaves the page where it is, an emptied page falls back and stays there, new rows on top do not throw him to page 1", () => {
    draw(names(9));
    flushSync(() => press(box, "Next page"));
    draw(names(9).filter((n) => n !== "r5"));
    expect(seen()).toBe("r6 r7 r8 r95–8 of 8");
    draw(["new", ...names(9)]);
    expect(seen()).toBe("r4 r5 r6 r75–8 of 10");
    flushSync(() => press(box, "Next page"));
    draw(names(8));
    expect(seen()).toBe("r5 r6 r7 r85–8 of 8");
    draw(names(12));
    expect(seen()).toBe("r5 r6 r7 r85–8 of 12");
  });
  test("a page he turns to while older rows are read wins over the page the read was for", async () => {
    let done = (_length: number) => {};
    let reading = false;
    function Reading() {
      const p = usePager(names(12), 4);
      const go = useReadingPager(p.pager, true, () => (reading ? undefined : new Promise<number>((r) => { reading = true; done = r; })));
      return <div><i>{p.visible.join(" ")}</i><button type="button" onClick={() => go(3)}>far</button><button type="button" onClick={() => go(1)}>near</button></div>;
    }
    flushSync(() => root.render(<Reading />));
    flushSync(() => press(box, "far"));
    flushSync(() => press(box, "near"));
    done(16);
    await Bun.sleep(0);
    flushSync(() => {});
    expect(box.textContent).toContain("r5 r6 r7 r8");
  });
  test("one page needs no pager", () => {
    draw(names(4));
    expect(box.textContent).toBe("r1 r2 r3 r4");
  });
});

test("the pager has 44 px buttons on touch, keeps the focus at its ends, and speaks both languages", () => {
  const html = () => renderToStaticMarkup(createElement(Pager, { page: 0, size: 4, total: 1300, onPage: () => {}, label: "Needs you" }));
  const buttons = html().match(/<button[^>]*>/g)!;
  expect(buttons).toHaveLength(2);
  for (const b of buttons) expect(b).toContain("max-sm:size-11");
  expect(buttons[0]).toContain('aria-disabled="true"');
  expect(html()).not.toContain(" disabled=");
  setCurrentLang("id");
  try {
    for (const s of ["1–4 dari 1.300", "Halaman sebelumnya", "Halaman berikutnya"]) expect(html()).toContain(s);
  } finally { setCurrentLang("en"); }
});

describe("what waits for him", () => {
  let stop = () => {};
  afterEach(() => { stop(); closeManagersSocket(); });
  const item = (n: number, over: Partial<NeedItem> = {}): NeedItem => ({ key: `question:${n}`, keys: [`question:${n}`], kind: "question", at: Date.now() - 60_000, managerId: null, taskId: null, title: `Thing ${n}.`, tone: "warning", canSnooze: false, ...over });
  async function shows(items: NeedItem[]) {
    const view: NeedsView = { at: Date.now(), count: items.length, items, later: 0, partial: [], closed: [] };
    stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
      fetch: async () => view, readOnly: () => false,
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
    });
    await new Promise((r) => setImmediate(r));
  }
  const Card = () => useNeedsCard({}).body;

  test("the card (also the phone's sheet) and the bell: four of thirteen, then the pager", async () => {
    await shows(Array.from({ length: 13 }, (_, i) => item(i + 1)));
    for (const html of [renderToStaticMarkup(<Card />), renderToStaticMarkup(<NeedsPeek />)]) {
      expect(html).toContain("Thing 4.");
      expect(html).not.toContain("Thing 5.");
      expect(html).toContain("1–4 of 13");
      expect(html).not.toContain("Show more");
    }
    expect(renderToStaticMarkup(<NeedsPeek />).match(/<button[^>]*role="menuitem"/g)).toHaveLength(2); // the menu's arrow keys reach them
  });

  test("a very long row is folded with Show all in the card, whole on the full page; its buttons stay", () => {
    const long = item(1, { title: "Which of the two ways do you want? ".repeat(9), detail: "Because of the old data. ".repeat(12) });
    const actions = { busy: new Set<string>(), act() {}, answerAll() {}, later() {}, back() {}, undoClosed() {}, said: [] };
    const row = { item: long, buttons: [{ label: "The first", act: { kind: "answer", id: 1, answer: "The first" } }] };
    const html = (fold: boolean, it = row) => renderToStaticMarkup(createElement(NeedRowView, { row: it, now: Date.now(), readOnly: false, actions, requests: [], fold } as never));
    expect(html(true)).toContain("line-clamp-3");
    expect(html(true)).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Show all</);
    expect(html(true)).toContain(">The first<");
    expect(html(false)).not.toMatch(/line-clamp|Show all/);
    expect(html(true, { ...row, item: item(1) })).not.toMatch(/line-clamp|Show all/);
  });
});
