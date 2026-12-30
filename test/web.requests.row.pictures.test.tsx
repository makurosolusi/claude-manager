import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { Row, type Opened, type RowContext } from "../src/web/components/requests.row.tsx";
import { barStateWord } from "../src/web/lib/journey.timeline.words.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1836: his pictures stand on the request's row, and the row's buttons stand in one place.

const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const picture = (n: number) => ({ key: String(n).repeat(64), mime: "image/png", uuid: `u${n}`, idx: 0 });
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add login", label: null, state: "checking", status: "review", yourCheck: true,
  askedAt: NOW, updatedAt: NOW, movedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const many = (n: number, total = n) => row({ pictures: { items: Array.from({ length: n }, (_, i) => picture(i + 1)), total } });
const opened: Opened[] = [];
const ctx: RowContext = { hidePaths: true, now: NOW, project: "/p", onAsk: () => {}, tell: () => {}, open: (o) => opened.push(o) };
const element = (r: RequestRow) => createElement("ul", null, createElement(Row, { row: r, keys: [r.key], ctx }));
const html = (r: RequestRow) => renderToStaticMarkup(element(r));
const thumbs = (out: string) => [...out.matchAll(/<button[^>]*aria-label="(Picture [^"]*enlarge[^"]*)"[^>]*class="([^"]*)"/g)].map((m) => ({ name: m[1]!, cls: m[2]! }));

type Node = { nodeName: string; childNodes: Node[]; getAttribute?: (k: string) => string | null };
const findNode = (n: Node, is: (n: Node) => boolean): Node | undefined => (is(n) ? n : n.childNodes.map((c) => findNode(c, is)).find(Boolean));
const propsOf = <T,>(n: Node): T => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as T;
/** Clicks the element named `label`; the button takes the focus itself, which `press` has no element for. */
function clickNamed(box: unknown, label: string): void {
  const hit = findNode(box as Node, (n) => n.getAttribute?.("aria-label") === label)!;
  propsOf<{ onClick: (e: object) => void }>(hit).onClick({ currentTarget: { focus() {} } });
}

let restore = () => {};
let root: Root | null = null;
// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Lightbox.preload());
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; opened.length = 0; setCurrentLang("en"); });

describe("the pictures on a row", () => {
  test("one is a lazy button beside the row's button, never inside it", () => {
    const out = html(many(1));
    expect(thumbs(out).map((b) => b.name)).toEqual(["Picture 1 of 1, enlarge: Add login"]);
    expect(out).toContain('alt="Picture 1 of 1 for Add login"');
    expect(out).toContain('loading="lazy"');
    expect(out).toContain('decoding="async"');
    expect(out).toContain("object-cover object-top");
    expect(out).not.toContain(">+");
    expect(out).not.toMatch(/<button(?:(?!<\/button>).)*<button/);
  });

  test("three stand side by side; a wide row keeps two and counts the rest", () => {
    const out = html(many(3));
    const shown = thumbs(out);
    expect(shown.map((b) => b.name)).toEqual([1, 2, 3].map((i) => `Picture ${i} of 3, enlarge: Add login`));
    expect(shown.map((b) => b.cls.includes("@[54rem]:hidden"))).toEqual([false, false, true]);
    expect(out.match(/>\+\d+</g)).toEqual([">+1<"]);
  });

  test("more than three: the last one shown says how many more there are", () => {
    const out = html(many(5, 9));
    expect(thumbs(out)).toHaveLength(3);
    // Wide (after two) and narrow (after three).
    expect(out.match(/>\+\d+</g)).toEqual([">+7<", ">+6<"]);
  });

  test("they stand in their own line, not in the badge column", () => {
    const out = html(many(2));
    const main = out.match(/<button[^>]*aria-haspopup="dialog".*?<\/button>/)![0];
    expect(main).not.toContain("<img");
    expect(out).toMatch(/<div data-media="true" class="[^"]*pl-10[^"]*">/);
    expect(out).not.toContain("top-10");
  });

  test("a click opens the viewer at that picture, not the request's window", () => {
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(element(many(3))));
    flushSync(() => clickNamed(box, "Picture 2 of 3, enlarge: Add login"));
    const viewer = markupOf(document.body);
    expect(viewer).toContain("Image viewer: Picture 2 of 3 for Add login");
    expect(viewer).toContain("Next image");
    expect(opened).toEqual([]);
  });

  test("one that cannot be loaded becomes a tile of the same size, without a broken image", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ error: "gone", reason: "deleted" })) as unknown as typeof fetch;
    try {
      const box = tinyBox();
      root = createRoot(box);
      flushSync(() => root!.render(element(many(1))));
      const img = findNode(box as unknown as Node, (n) => n.nodeName === "IMG")!;
      flushSync(() => propsOf<{ onError: () => void }>(img).onError());
      await Bun.sleep(5);
      const shown = markupOf(box);
      expect(shown).not.toContain("<img");
      expect(shown).toContain("This picture was deleted.");
      expect(shown).toContain("h-11 w-16");
    } finally {
      globalThis.fetch = real;
    }
  });

  test("none, an older host or an unfiled message without one: no box and no extra room", () => {
    for (const r of [row(), row({ key: "M:4", id: null, status: null, state: "received" }), row({ pictures: { items: [], total: 0 } })]) {
      const out = html(r);
      expect(out).not.toContain("<img");
      expect(out).not.toContain("cursor-zoom-in");
    }
    expect(html(row())).not.toContain("data-media");
  });

  test("an unfiled message shows its picture too", () => {
    expect(html(row({ key: "M:4", id: null, status: null, state: "received", pictures: { items: [picture(1)], total: 1 } }))).toContain("<img");
  });
});

describe("a timeline bar's state", () => {
  test("says finished work is being checked, in both languages", () => {
    const bar = { state: "checking" as const };
    expect(barStateWord(bar)).toBe("Being checked");
    setCurrentLang("id");
    expect(barStateWord(bar)).toBe("Sedang diperiksa");
  });
});

describe("the row's buttons", () => {
  const names = (out: string) => [...out.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]!);

  test("the answer, Ask, Discuss again, then the rest; one line where wide, else the quiet ones wrap together", () => {
    const out = html(row());
    expect(names(out).slice(0, 5)).toEqual(["Done: Add login", "Not right yet: Add login", "Ask about Add login", "Discuss again: Add login", "More actions: Add login"]);
    expect(out).toContain("@[54rem]:[&amp;&gt;div]:flex-nowrap");
    expect(out).not.toContain(" [&amp;&gt;div]:flex-nowrap");
    expect(out).toContain('<div class="flex min-w-0 flex-wrap items-center gap-1.5');
    expect(out.match(/<button[^>]*aria-label="Not right yet: Add login"[^>]*>|<button[^>]*class="[^"]*"[^>]*aria-label="Not right yet: Add login"/)![0]).toContain("@[24rem]:inline-flex");
  });

  test("a waiting step's \"Not yet\" is also in the menu, once, in Indonesian too", () => {
    setCurrentLang("id");
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(element(row({ state: "waiting", status: "in_progress", step: { id: 2, status: "todo" } }))));
    const shown = markupOf(box);
    expect(shown).toContain("Sudah beres");
    expect(shown).toContain("Belum beres");
    expect(shown).toContain("hidden @[24rem]:inline-flex");
  });
});
