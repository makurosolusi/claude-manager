import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Journey } from "../src/board/journey.types.ts";
import type { RequestCard } from "../src/board/request.card.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import * as cardModule from "../src/web/components/request.card.tsx";
import { emptyView } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { CardDetails, CardJourneys } from "../src/web/components/workspace.journey.incard.tsx";
import { JourneyCard } from "../src/web/components/workspace.journey.tsx";
import * as spot from "../src/web/lib/spotlight.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// T-1757: the strip leads to the request's card in the chat, which holds its steps.
const NOW = Date.now();
const journey = (requestId: number, title: string): Journey => ({
  requestId, title, asked: "", askedAt: NOW, state: "working",
  steps: [{ title: `Build ${requestId}`, state: "now" }, { title: `Ship ${requestId}`, state: "next" }],
  done: 0, total: 2, eta: null, waiting: [], events: [], updatedAt: NOW - requestId,
});
const journeys = [journey(1, "Add a login page"), journey(2, "Fix the footer")];

type Node = { childNodes: Node[]; parentNode: Node | null; hasAttribute?: (k: string) => boolean; dataset?: Record<string, string> };
type Props = { "aria-label"?: string; "aria-expanded"?: boolean; onClick?: () => void; children?: unknown } & Record<string, unknown>;
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Props | undefined;
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];

describe("a request's card and the strip", () => {
  let restore = () => {};
  let box: HTMLElement;
  let root: Root;
  let scrolls = 0;
  let shown: string[] = [];
  let proto: { closest: (selector: string) => unknown };
  let closest: (selector: string) => unknown;
  beforeAll(() => {
    restore = installTinyDom();
    proto = Object.getPrototypeOf(tinyBox());
    closest = proto.closest;
    proto.closest = function (this: Node, selector: string) {
      if (selector === ".overflow-y-auto") return { dispatchEvent: () => { scrolls++; return true; } };
      let at: Node | null = this;
      while (at && !at.hasAttribute?.("data-request-card")) at = at.parentNode;
      if (at) at.dataset ??= {};
      return at;
    };
  });
  afterAll(async () => {
    await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
    proto.closest = closest;
    restore();
  });
  let spies: { mockRestore: () => void }[] = [];
  beforeEach(() => {
    scrolls = 0;
    shown = [];
    spies = [spyOn(spot, "spotlight").mockImplementation(async (id) => { shown.push(id); return true; })];
    box = tinyBox();
    root = createRoot(box);
  });
  afterEach(() => { flushSync(() => root.unmount()); for (const s of spies) s.mockRestore(); setCurrentLang("en"); });

  const nodes = () => all(box as unknown as Node);
  const button = (label: string) => nodes().find((n) => propsOf(n)?.["aria-label"] === label);
  const click = (node: Node) => flushSync(() => propsOf(node)!.onClick!());
  /** The card's own disclosure: the button that says "Details" and nothing else. */
  const toggle = () => nodes().find((n) => propsOf(n)?.type === "button" && propsOf(n)?.["aria-expanded"] !== undefined && (n as unknown as { textContent: string }).textContent === "Details");
  const page = (withCard: boolean, list: readonly Journey[] = journeys) => createElement(CardJourneys, {
    chat: "c1", journeys: list,
    children: [
      createElement(JourneyCard, { key: "strip", chatId: "c1", journeys: list, hidePaths: false, onAsk: () => {} }),
      withCard && createElement("section", { key: "card", "data-request-card": true }, createElement(CardDetails, { request: 1, name: undefined, hidePaths: false })),
    ],
  });
  const draw = (...args: Parameters<typeof page>) => flushSync(() => root.render(page(...args)));
  const card = () => markupOf(box).split("<SECTION data-request-card")[1]!;

  test("folded in the card, without Ask; opening draws the steps and tells the chat where he is", async () => {
    draw(true);
    expect(propsOf(toggle()!)!["aria-expanded"]).toBe(false);
    expect(card()).not.toContain("Build 1");
    click(toggle()!);
    expect(propsOf(toggle()!)!["aria-expanded"]).toBe(true);
    expect(card()).toContain("Build 1");
    expect(card()).not.toContain("Build 2");
    expect(card()).not.toContain("Ask about");
    expect(scrolls).toBe(1);
    click(toggle()!);
    expect(card()).not.toContain("Build 1");
  });

  test("the card's details say nothing its head says, and are not offered when nothing is left", () => {
    const quiet: Journey = { ...journey(1, "Add a login page"), steps: [], total: 0 };
    draw(true, [{ ...quiet, events: [{ at: NOW, text: "Started the build", tone: "info" }] }]);
    click(toggle()!);
    expect(card()).toContain("Started the build");
    for (const said of ["Add a login page", "Nobody is working on it", "Asked "]) expect(card()).not.toContain(said);
    draw(true, [quiet]);
    expect(toggle()).toBeUndefined();
  });

  test("the strip's chevron leads to a card that is drawn, else opens details in the strip", async () => {
    draw(false);
    expect(button("Details of Add a login page")).toBeDefined();
    draw(true);
    await Bun.sleep(5); // the card says it is drawn in an effect
    expect(button("Details of Add a login page")).toBeUndefined();
    expect(button("Details of Fix the footer")).toBeDefined();
    click(button("Show in the chat: Add a login page")!);
    expect(shown).toEqual(["card:c1:1"]);
    expect(card()).toContain("Build 1");
    expect(propsOf(toggle()!)!["aria-expanded"]).toBe(true);
    // Pressed again it stays open.
    click(button("Show in the chat: Add a login page")!);
    expect(propsOf(toggle()!)!["aria-expanded"]).toBe(true);
    draw(false);
    await Bun.sleep(5);
    expect(button("Details of Add a login page")).toBeDefined();
  });

  test("in Indonesian the chevron says it too", async () => {
    setCurrentLang("id");
    draw(true);
    await Bun.sleep(5);
    expect(button("Tampilkan di chat: Add a login page")).toBeDefined();
  });

  test("a change in a request draws no kept chat row again", () => {
    const drawn = spyOn(cardModule, "RequestCardView");
    spies.push(drawn);
    const view = emptyView();
    view.chat = { ...view.chat, messages: [{ id: "u1", role: "user", text: "add a login page", toolIds: [] }] };
    const cards = [{ anchor: "u1", runs: [], running: 0, row: { key: "T:1", id: 1, title: "Add a login page", label: null, state: "working", status: "in_progress", askedAt: NOW, movedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 2, waiting: 0, unverified: false, checked: false, last: null } }] as unknown as RequestCard[];
    const thread = createElement(ChatThread, { view, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: () => {}, hasTranscript: false, pending: [], onDismissPending: () => {}, running: false, cards });
    const render = (list: Journey[]) => flushSync(() => root.render(createElement(CardJourneys, { chat: "c1", journeys: list, children: thread })));
    render(journeys);
    click(toggle()!);
    const before = drawn.mock.calls.length;
    render([{ ...journeys[0]!, steps: [{ title: "Build again", state: "now" }, { title: "Ship 1", state: "next" }] }, journeys[1]!]);
    expect(markupOf(box)).toContain("Build again");
    expect(drawn.mock.calls.length).toBe(before);
  });
});
