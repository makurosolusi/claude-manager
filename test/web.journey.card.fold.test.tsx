import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// T-1251: the card changes size only by his click; the choice to keep it on one line is remembered in the browser.
const NOW = Date.now();
const journey = (requestId: number, title: string): Journey => ({
  requestId, title, asked: "", askedAt: NOW, state: "working",
  steps: [{ title: "Build", state: "now" }], done: 0, total: 1, eta: null, waiting: [], events: [], updatedAt: NOW - requestId,
});
const journeys = [journey(1, "Add a login page"), journey(2, "Fix the footer")];

type Node = { childNodes: Node[]; focus?: () => void };
type Props = { "aria-label"?: string; "aria-expanded"?: boolean; onClick?: () => void } & Record<string, unknown>;
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Props | undefined;
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];

describe("minimising the journey card", () => {
  const realStore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  const useStore = (value: object) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  let restore = () => {};
  let box: HTMLElement;
  let root: Root;
  let focused: Node | undefined;
  let proto: Node;
  beforeAll(() => {
    restore = installTinyDom();
    proto = Object.getPrototypeOf(tinyBox()) as Node; // the tiny page has no focus of its own
    proto.focus = function (this: Node) { focused = this; };
  });
  afterAll(async () => {
    await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
    if (realStore) Object.defineProperty(globalThis, "localStorage", realStore); else delete (globalThis as { localStorage?: unknown }).localStorage;
    delete proto.focus;
    restore();
  });
  beforeEach(() => {
    store.clear();
    useStore({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    focused = undefined;
    box = tinyBox();
    root = createRoot(box);
  });
  afterEach(() => { flushSync(() => root.unmount()); setCurrentLang("en"); });

  const draw = (chatId: string) => flushSync(() => root.render(createElement(JourneyCard, { key: chatId, chatId, journeys, hidePaths: false })));
  const nodes = () => all(box as unknown as Node);
  const button = (label: string) => nodes().find((n) => propsOf(n)?.["aria-label"] === label);
  const click = (label: string) => propsOf(button(label)!)!.onClick!();

  test("neither the pointer nor the focus can change it, open or minimised", () => {
    draw("a");
    const handlers = () => nodes().flatMap((n) => Object.keys(propsOf(n) ?? {})).filter((k) => /^on(Pointer|Mouse|Touch|Focus|Blur)/.test(k));
    expect(handlers()).toEqual([]);
    click("Minimise to one line");
    expect(handlers()).toEqual([]);
  });

  test("the chat hands the card nothing about where he has scrolled", async () => {
    const source = await Bun.file(new URL("../src/web/components/workspace.active.tsx", import.meta.url)).text();
    const use = source.split("\n").find((line) => line.includes("<JourneyCard"))!;
    expect(use).not.toContain("atBottom");
  });

  test("minimise gives one line, remembered on a new mount and in another chat; opening brings the rows back", () => {
    draw("a");
    expect(propsOf(button("Minimise to one line")!)!["aria-expanded"]).toBe(true);
    click("Minimise to one line");
    const line = () => markupOf(box);
    expect(line()).toContain("Add a login page");
    expect(line()).toContain(">+1<");
    expect(line()).not.toContain("Fix the footer");
    expect(nodes().filter((n) => propsOf(n)?.onClick)).toHaveLength(1);
    const expand = button("Show the running requests")!;
    expect(propsOf(expand)!["aria-expanded"]).toBe(false);
    expect(focused).toBe(expand);

    flushSync(() => root.unmount());
    root = createRoot(box);
    draw("b");
    expect(line()).not.toContain("Fix the footer");

    click("Show the running requests");
    expect(line()).toContain("Fix the footer");
    expect(focused).toBe(button("Minimise to one line")!);
    draw("a");
    expect(line()).toContain("Fix the footer");
  });

  test("there is no close button, and a mark left by the old one no longer hides the card", () => {
    store.set("cm-journey-dismissed:a", "99");
    draw("a");
    expect(markupOf(box)).toContain("Add a login page");
    expect(markupOf(box)).toContain("lucide-minus");
    const labels = nodes().filter((n) => propsOf(n)?.onClick).map((n) => propsOf(n)!["aria-label"]).filter(Boolean);
    expect(labels).toEqual(["Details of Add a login page", "Minimise to one line", "Details of Fix the footer"]);
  });

  test("a store that cannot be read leaves it open", () => {
    useStore({ getItem: () => { throw new Error("blocked"); } });
    expect(renderToStaticMarkup(<JourneyCard journeys={journeys} hidePaths={false} />)).toContain("Fix the footer");
  });

  test("both buttons are named in Indonesian too", () => {
    setCurrentLang("id");
    draw("a");
    click("Kecilkan jadi satu baris");
    expect(button("Tampilkan lagi permintaan yang berjalan")).toBeDefined();
  });
});
