import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Idea } from "../src/ideas/ideas.types.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { IdeasPanel } from "../src/web/components/workspace.ideas.tsx";
import type { IdeaBox } from "../src/web/lib/ideas.use.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// A picture mark in an idea's text is the chat's small button, and opens that picture (T-2161).

const picture = (sha: string) => ({ sha, mime: "image/png", name: `${sha}.png`, thumb: `data:image/jpeg;base64,${sha}`, bytes: 1 });
const idea = (text: string, pictures: number): Idea => ({
  id: "idea-marks", project: "/p", text, pos: 1, rev: 1, createdAt: 0, updatedAt: 0, discussedAt: null, sentUuid: null, deletedAt: null,
  pictures: ["aaa", "bbb"].slice(0, pictures).map(picture),
});

interface Node { nodeName: string; textContent: string; childNodes: Node[] }
type Props = Record<string, any>;
const propsOf = (n: Node): Props => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Props;
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];

let restore = (): void => undefined;
let root: Root | null = null;
let box: HTMLElement;
// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Lightbox.preload());
beforeAll(() => { restore = installTinyDom(); });
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
});
afterAll(async () => {
  await Bun.sleep(20); // React's queued effects still need the page
  restore();
});

const nodes = () => all(box as unknown as Node);
const card = () => nodes().find((n) => propsOf(n)["aria-expanded"] !== undefined)!;
const paragraph = () => nodes().find((n) => n.nodeName === "P" && String(propsOf(n).className).includes("whitespace-pre-wrap"));
const marks = () => nodes().filter((n) => n.nodeName === "BUTTON" && /^Open image \d+$/.test(propsOf(n)["aria-label"] ?? ""));
/** The viewer is a portal into the page's body, outside the card's own box. */
const viewers = () => all(document.body as unknown as Node).map((n) => propsOf(n)).filter((p) => p.role === "dialog").map((p) => p["aria-label"]);
const click = (n: Node) => flushSync(() => propsOf(n).onClick({}));

function show(text: string, pictures: number) {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(IdeasPanel, {
    list: { open: [idea(text, pictures)], discussed: [], deleted: [] }, box: {} as IdeaBox, act: () => {}, readOnly: true, onDeleted() {}, onBoth() {},
  })));
}

describe("picture marks on an idea's card", () => {
  test("case 1: a mark is a button without brackets, and the words keep their spaces and line breaks", () => {
    show("[Gambar 1] tombol simpan terlalu kecil\ndi halaman laporan", 1);
    expect(marks().map((b) => [b.textContent, propsOf(b)["aria-label"]])).toEqual([["Gambar 1", "Open image 1"]]);
    expect(paragraph()!.textContent).toBe("Gambar 1 tombol simpan terlalu kecil\ndi halaman laporan");
    expect(box.textContent).not.toContain("[");
  });

  test("case 2: a click opens that picture and leaves the card as it was", () => {
    show("[Gambar 1] tombol simpan terlalu kecil", 1);
    click(card()); // the title says all of the words, so the text shows once the card is open
    expect(viewers()).toEqual([]);
    click(marks()[0]!);
    expect(viewers()).toEqual(["Image viewer: aaa.png"]);
    expect(propsOf(card())["aria-expanded"]).toBe(true);
  });

  test("case 3: each of two marks opens its own picture", () => {
    show("[Image 2] and [Image 1]", 2);
    click(card()); // the title says all of the words, so the text shows once the card is open
    expect(marks().map((b) => b.textContent)).toEqual(["Image 2", "Image 1"]);
    expect(paragraph()!.textContent).toBe("Image 2 and Image 1");
    click(marks()[0]!);
    expect(viewers()).toEqual(["Image viewer: bbb.png"]);
    expect(propsOf(card())["aria-expanded"]).toBe(true);
  });

  test("case 4: a number the idea has no picture for stays text", () => {
    show("[Gambar 3]", 1);
    expect(marks()).toEqual([]);
    expect(paragraph()!.textContent).toBe("[Gambar 3]");
  });

  test("case 5: text without marks is as before", () => {
    show("tolong tambahkan mode gelap untuk halaman laporan, karena malam silau", 1);
    expect(marks()).toEqual([]);
    expect(paragraph()!.textContent).toBe("tolong tambahkan mode gelap untuk halaman laporan, karena malam silau");
  });

  test("case 6: a picture with no text is named by it, with no words below", () => {
    show("", 1);
    expect(propsOf(card()).title).toBe("Picture");
    expect(marks()).toEqual([]);
    expect(paragraph()?.textContent ?? "").toBe("");
  });

  test("case 7: the same mark twice gives two buttons for the same picture", () => {
    show("[Image 1] sama dengan [Image 1] tapi lebih kecil", 1);
    click(card());
    expect(marks()).toHaveLength(2);
    for (const b of marks()) {
      click(b);
      expect(viewers()).toEqual(["Image viewer: aaa.png"]);
      flushSync(() => propsOf(all(document.body as unknown as Node).find((n) => propsOf(n)["aria-label"] === "Close")!).onClick({}));
      expect(viewers()).toEqual([]);
    }
  });
});
