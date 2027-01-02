import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { CardReorder } from "../src/web/components/workspace.dock.cards.tsx";
import { CardMenu } from "../src/web/components/workspace.dock.menu.tsx";
import { NeedsListedTile } from "../src/web/components/workspace.dock.needs.tile.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { asDrawn, DOCK_HIDDEN_KEY, DOCK_ORDER_KEY, DOCK_PLACED_KEY, readOrder } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_OPEN_KEY, type DockCardId } from "../src/web/lib/workspace.layout.ts";
import { installTinyDom } from "./tiny.dom.helpers.ts";

// Every card has its grip, and stays where he puts it (T-1911). test-only fixtures
const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps: [{ id: "T-1", text: "Pay", state: "review", createdAt: 1 }], debt: [], card: null };
const bot = { taskId: "a1", name: "coder", nickname: "Ana", step: "Editing files", since: "2026-12-14T10:00:00Z" };
const data = (live = true): DockData => ({
  run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live, mood: "done", label: "Done", bots: live ? [bot] : [], shells: [], shellInfos: [] } as unknown as DockData["run"],
  session: { usedPct: 10, costUsd: 0 }, board, onOpenBoard: () => {},
});
const SHOWN: DockCardId[] = ["work", "now", "people", "notes"];
const HIDDEN = DOCK_CARD_IDS.filter((id) => !SHOWN.includes(id)).join(",");

const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const g = globalThis as unknown as { localStorage?: unknown; fetch: unknown };
const real = { localStorage: g.localStorage, fetch: g.fetch };
let restore: () => void = () => {};
let page: Root | null = null;
let host: Element;

beforeAll(() => LazyDockCards.preload());
beforeEach(() => { store.set(DOCK_HIDDEN_KEY, HIDDEN); g.localStorage = fake; g.fetch = () => new Promise(() => {}); });
afterEach(() => { if (page) flushSync(() => page!.unmount()); page = null; store.clear(); g.localStorage = real.localStorage; g.fetch = real.fetch; });

/** The dock drawn into a page that can be acted on. */
function mount(live = true): void {
  host = document.createElement("div");
  page = createRoot(host);
  draw(live);
}
const draw = (live: boolean) => flushSync(() => page!.render(createElement(ChatDock, { docked: true, ...data(live) })));

type Props = Record<string, (e?: unknown) => void> & { className: string; children?: unknown };
interface Node { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const find = (test: (n: Node) => boolean): Node => all(host as unknown as Node).find(test)!;
const named = (start: string) => find((n) => !!n.getAttribute?.("aria-label")?.startsWith(start));
const props = (n: Node): Props => (n as unknown as Record<string, Props>)[Object.keys(n).find((k) => k.startsWith("__reactProps"))!]!;
const slot = (id: DockCardId) => find((n) => n.getAttribute?.("data-widget") === id);
const drawn = () => all(host as unknown as Node).map((n) => n.getAttribute?.("data-widget")).filter(Boolean);
const grip = (title: string) => props(named(`Move ${title} widget`));
const event = { preventDefault: () => {}, dataTransfer: { setData: () => {} }, currentTarget: null };
const arrow = (title: string, key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Tab") => flushSync(() => grip(title).onKeyDown!({ ...event, key }));
function drag(title: string, onto: DockCardId): string {
  flushSync(() => grip(title).onDragStart!(event));
  flushSync(() => props(slot(onto)).onDragOver!(event));
  const over = props(slot(onto)).className;
  flushSync(() => props(slot(onto)).onDrop!(event));
  return over;
}
const press = (label: string) => flushSync(() => props(find((n) => n.nodeName === "BUTTON" && (n.getAttribute?.("aria-label") ?? n.textContent) === label)).onClick!());
const listed = () => all(host as unknown as Node).flatMap((n) => /^Move (.+) up$/.exec(n.getAttribute?.("aria-label") ?? "")?.[1] ?? []);

const markup = () => renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data() }));
/** The classes around the grip of `title`, and what stands between it and the next "⋯". */
const gripIn = (html: string, title: string) => new RegExp(`(?:<span class="([^"]*)">)?<button type="button" draggable="true" aria-label="Move ${title} widget[^>]*>(.*?)aria-label="Actions for ${title}"`).exec(html)!;

/** On a closed tile the grip stands last: the classes around it, after that card's "⋯". */
const tileGripIn = (html: string, title: string) => new RegExp(`aria-label="Actions for ${title}"(?:(?!aria-label="(?:Actions|Move) ).)*<span class="([^"]*)"><button type="button" draggable="true" aria-label="Move ${title} widget`).exec(html)!;

describe("the grip in a card's header", () => {
  test("a closed tile has it directly after ⋯, muted without hover", () => {
    const classes = tileGripIn(markup(), "Notes")[1];
    expect(classes!.split(" ")).toContain("opacity-60");
    expect(classes!.split(" ")).not.toContain("opacity-0");
  });
  test("on a phone a closed tile has only ⋯, so its title keeps the room; an open one keeps the grip", () => {
    store.set(DOCK_OPEN_KEY, "people");
    const out = markup();
    expect(tileGripIn(out, "Notes")[1]!.split(" ")).toContain("max-sm:hidden");
    expect(gripIn(out, "People")[1]).not.toContain("max-sm:hidden");
    const title = /<span class="([^"]*)"><svg[^>]*lucide-notebook-pen/.exec(out)![1]!.split(" ");
    expect(title.filter((c) => c.startsWith("max-sm:"))).toEqual(["max-sm:pr-10"]);
    // The wider room for two buttons must not reach a phone under a finger or a focus.
    expect(title.filter((c) => c.endsWith(":pr-11")).every((c) => c.startsWith("sm:"))).toBe(true);
  });
  test("an open tile and a block show it without hover, except in a narrow column", () => {
    store.set(DOCK_OPEN_KEY, "people");
    for (const title of ["People", "Tasks"]) {
      const [, classes, between] = gripIn(markup(), title);
      expect(between!.match(/<button/g)).toHaveLength(1);
      expect(classes!.split(" ")).not.toContain("opacity-0");
      expect(classes).toContain("@max-[15rem]:opacity-0");
    }
  });
  test("a card's search stands left of the grip", () => {
    expect(markup()).toMatch(/aria-label="Search tasks"(?:(?!<button).)*<\/button><\/span><span[^>]*><button[^>]*aria-label="Move Tasks widget/);
  });
  test("the listed Needs you tile has it too", () => {
    const r: CardReorder = { over: false, first: false, last: false, onMove: () => {}, onDragStart: () => {}, onDragEnd: () => {}, onDragOver: () => {}, onDrop: () => {} };
    const out = renderToStaticMarkup(createElement(NeedsListedTile, { title: "Needs you", count: 2, wide: false, reorder: r, menu: createElement("i", { id: "menu" }) }));
    expect(out).toMatch(/<i id="menu"><\/i><\/span><span[^>]*><button[^>]*aria-label="Move Needs you widget/);
  });
  test("⋯ offers no step past an end", () => {
    const items = (first: boolean, last: boolean) => {
      const menu = CardMenu({ id: "work", title: "Tasks", reorder: { first, last } as CardReorder }) as unknown as { props: { children: { props: { items: { label: string }[] } } } };
      return menu.props.children.props.items.map((i) => i.label);
    };
    expect(items(true, false)).toEqual(["Move down"]);
    expect(items(false, true)).toEqual(["Move up"]);
    expect(items(false, false)).toEqual(["Move up", "Move down"]);
  });
});

describe("his order wins", () => {
  beforeAll(() => { restore = installTinyDom(); });
  // React may still have work queued for the page it left.
  afterAll(async () => { await Bun.sleep(20); restore(); });
  test("a first move starts from the screen: drawn cards take the drawn sequence, the others keep their place", () => {
    expect(asDrawn(["notes", "coming", "people", "now", "work"], ["now", "work", "notes", "people"])).toEqual(["now", "coming", "work", "notes", "people"]);
  });
  test("never moved: blocks first, then tiles", () => {
    mount();
    expect(drawn()).toEqual(["work", "now", "people", "notes"]);
    expect(store.has(DOCK_PLACED_KEY)).toBe(false);
  });
  test("a tile dropped on a block stays there, alone on its row, with the ring while over it", () => {
    mount();
    expect(drag("Notes", "work")).toContain("ring-2");
    expect(drawn()).toEqual(["notes", "work", "now", "people"]);
    expect(store.get(DOCK_PLACED_KEY)).toBe("1");
    expect(props(slot("notes")).className).toContain("col-span-full");
    expect(host.textContent).toContain("Notes moved to position 1 of 4");
  });
  test("a key step goes past the neighbour he sees, over the border of blocks and tiles", () => {
    mount();
    arrow("People", "ArrowUp");
    expect(drawn()).toEqual(["work", "people", "now", "notes"]);
  });
  test("left and right step like up and down, another key does not, and the grip's name says the arrow keys", () => {
    mount();
    arrow("People", "ArrowLeft");
    expect(drawn()).toEqual(["work", "people", "now", "notes"]);
    arrow("People", "ArrowRight");
    expect(drawn()).toEqual(["work", "now", "people", "notes"]);
    arrow("People", "Tab");
    expect(drawn()).toEqual(["work", "now", "people", "notes"]);
    expect(markup()).toContain('aria-label="Move People widget. Drag, or press the arrow keys"');
    setCurrentLang("id");
    try { expect(markup()).toContain("widget People. Seret, atau tekan tombol panah"); } finally { setCurrentLang("en"); }
  });
  test("a grip key past an end does nothing", () => {
    mount();
    arrow("Tasks", "ArrowUp");
    arrow("Notes", "ArrowDown");
    expect(drawn()).toEqual(["work", "now", "people", "notes"]);
    expect(store.has(DOCK_PLACED_KEY)).toBe(false);
  });
  test("a tile that turns into a block stays at its place", () => {
    store.set(DOCK_PLACED_KEY, "1");
    store.set(DOCK_ORDER_KEY, "people,work,notes,now");
    mount(false);
    expect(drawn()).toEqual(["people", "work", "notes", "now"]);
    draw(true);
    expect(drawn()).toEqual(["people", "work", "notes", "now"]);
    expect(props(slot("now")).className).toContain("col-span-full");
  });
  test("a first move over an older saved order moves only that card; a hidden one keeps its position", () => {
    store.set(DOCK_ORDER_KEY, "notes,coming,people,now,work");
    mount();
    expect(drawn()).toEqual(["now", "work", "notes", "people"]);
    const at = readOrder().indexOf("coming");
    arrow("Working now", "ArrowDown");
    expect(drawn()).toEqual(["work", "now", "notes", "people"]);
    expect(readOrder().indexOf("coming")).toBe(at);
  });
  test("Customize lists and steps the widgets as they are drawn, and Reset to default puts blocks first again", () => {
    store.set(DOCK_ORDER_KEY, "people,now,notes,work");
    mount();
    press("Customize widgets");
    const shownOf = () => listed().filter((t) => ["Tasks", "Working now", "Terminal", "People", "Notes"].includes(t));
    expect(shownOf()).toEqual(["Working now", "Tasks", "Terminal", "People", "Notes"]);
    press("Move People up");
    expect(shownOf()).toEqual(["Working now", "Tasks", "People", "Terminal", "Notes"]);
    expect(store.get(DOCK_PLACED_KEY)).toBe("1");
    press("Reset to default");
    expect(store.has(DOCK_PLACED_KEY)).toBe(false);
    expect(store.has(DOCK_ORDER_KEY)).toBe(false);
    expect(drawn().filter((id) => SHOWN.includes(id as DockCardId))).toEqual(["work", "now", "people", "notes"]);
  });
  test("with storage blocked a move still holds for this page view", () => {
    const blocked = () => { throw new Error("blocked"); };
    g.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
    mount();
    const start = drawn();
    arrow("People", "ArrowUp");
    const at = start.indexOf("people");
    expect(drawn()[at - 1]).toBe("people");
    expect(drawn()[at]).toBe(start[at - 1]!);
  });
});
