import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { Row, type Opened, type RowContext } from "../src/web/components/requests.row.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1836: his picture stands small on the request's row, and the row's buttons stand in one place.

const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const picture = (n: number) => ({ key: String(n).repeat(64), mime: "image/png", uuid: `u${n}`, idx: 0 });
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add login", label: null, state: "checking", status: "review",
  askedAt: NOW, updatedAt: NOW, movedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const opened: Opened[] = [];
const ctx: RowContext = { hidePaths: true, now: NOW, project: "/p", onAsk: () => {}, tell: () => {}, open: (o) => opened.push(o) };
const element = (r: RequestRow) => createElement("ul", null, createElement(Row, { row: r, keys: [r.key], ctx }));
const html = (r: RequestRow) => renderToStaticMarkup(element(r));

type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
/** Clicks the element named `label`; the button takes the focus itself, which `press` has no element for. */
function clickNamed(box: unknown, label: string): void {
  const find = (n: Node): Node | undefined => (n.getAttribute?.("aria-label") === label ? n : n.childNodes.map(find).find(Boolean));
  const hit = find(box as Node)!;
  const props = Object.entries(hit).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
  props.onClick({ currentTarget: { focus() {} } });
}

let restore = () => {};
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; opened.length = 0; setCurrentLang("en"); });

describe("the picture on a row", () => {
  test("is a small lazy button beside the row's button, never inside it", () => {
    const out = html(row({ pictures: { items: [picture(1)], total: 1 } }));
    expect(out).toContain('aria-label="Picture 1 of 1 for Add login"');
    expect(out).toContain('alt="Picture 1 of 1 for Add login"');
    expect(out).toContain('loading="lazy"');
    expect(out).not.toContain(">+");
    expect(out).not.toMatch(/<button(?:(?!<\/button>).)*<button/);
  });

  test("says how many more there are", () => {
    const out = html(row({ pictures: { items: [picture(1), picture(2)], total: 9 } }));
    expect(out).toContain('aria-label="Picture 1 of 9 for Add login"');
    expect(out).toContain(">+8</span>");
  });

  test("a click opens the big picture, not the request's window", () => {
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(element(row({ pictures: { items: [picture(1), picture(2)], total: 2 } }))));
    flushSync(() => clickNamed(box, "Picture 1 of 2 for Add login"));
    const viewer = markupOf(document.body);
    expect(viewer).toContain("Image viewer: Picture 1 of 2 for Add login");
    expect(viewer).toContain("Next image");
    expect(opened).toEqual([]);
  });

  test("none, an older host or an unfiled message without one: no box and no extra room", () => {
    for (const r of [row(), row({ key: "M:4", id: null, status: null, state: "received" }), row({ pictures: { items: [], total: 0 } })]) {
      const out = html(r);
      expect(out).not.toContain("<img");
      expect(out).not.toContain("cursor-zoom-in");
    }
    expect(html(row())).not.toContain("min-h-20");
  });

  test("an unfiled message shows its picture too", () => {
    expect(html(row({ key: "M:4", id: null, status: null, state: "received", pictures: { items: [picture(1)], total: 1 } }))).toContain("<img");
  });
});

describe("the row's buttons", () => {
  const names = (out: string) => [...out.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]!);

  test("stand on one line: the answer, Ask, then the rest; the second answer only where there is room", () => {
    const out = html(row());
    expect(names(out).slice(0, 4)).toEqual(["Done: Add login", "Not right yet: Add login", "Ask about Add login", "More actions: Add login"]);
    expect(out).toContain("[&amp;&gt;div]:flex-nowrap");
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
