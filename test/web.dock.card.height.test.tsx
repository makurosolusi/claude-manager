import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { DockCard } from "../src/web/components/workspace.dock.cards.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { TONE_CLASSES } from "../src/web/lib/color.tokens.ts";
import { CARD_HEIGHTS_KEY, clampCardHeight, readCardHeights } from "../src/web/lib/dock.card.height.ts";
import { DOCK_HIDDEN_KEY } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS, DOCK_OPEN_KEY, type DockCardId } from "../src/web/lib/workspace.layout.ts";
import { installTinyDom } from "./tiny.dom.helpers.ts";

// Every open card can be made taller or shorter by its bottom edge (T-2786). test-only fixtures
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
const g = globalThis as unknown as Record<string, unknown>;
const real = { localStorage: g.localStorage, fetch: g.fetch };
const listeners = new Map<string, Set<(e: unknown) => void>>();
let restore: () => void = () => {};
let page: Root | null = null;
let host: Element;

beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  restore = installTinyDom();
  g.addEventListener = (type: string, fn: (e: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn);
  g.removeEventListener = (type: string, fn: (e: unknown) => void) => void listeners.get(type)?.delete(fn);
  const style = document.body.style as unknown as Record<string, unknown>;
  style.removeProperty = (k: string) => void delete style[k === "user-select" ? "userSelect" : k];
});
// React may still have work queued for the page it left.
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => { store.set(DOCK_HIDDEN_KEY, HIDDEN); g.localStorage = fake; g.fetch = () => Promise.reject(new Error("offline")); g.innerHeight = 1000; });
afterEach(() => { unmount(); store.clear(); listeners.clear(); g.localStorage = real.localStorage; g.fetch = real.fetch; delete g.innerHeight; });

const draw = (docked = true, live = true) => flushSync(() => page!.render(createElement(ChatDock, { docked, ...data(live) })));
function mount(docked = true, live = true): void {
  host = document.createElement("div");
  page = createRoot(host);
  draw(docked, live);
}
function unmount(): void { if (page) flushSync(() => page!.unmount()); page = null; }

type Props = Record<string, (e?: unknown) => void> & { className: string; style?: { height?: number } };
interface Node { nodeName: string; childNodes: Node[]; textContent: string; offsetHeight?: number; getAttribute?: (k: string) => string | null }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const nodes = () => all(host as unknown as Node);
const props = (n: Node): Props => (n as unknown as Record<string, Props>)[Object.keys(n).find((k) => k.startsWith("__reactProps"))!]!;
const slot = (id: DockCardId) => nodes().find((n) => n.getAttribute?.("data-widget") === id)!;
const bodyOf = (id: DockCardId) => all(slot(id)).find((n) => n.nodeName === "DETAILS")!.childNodes[1]!;
const gripOf = (id: DockCardId) => all(slot(id)).find((n) => n.getAttribute?.("role") === "separator");
const heightOf = (id: DockCardId) => props(bodyOf(id)).style?.height;
const saved = () => JSON.parse(store.get(CARD_HEIGHTS_KEY) ?? "{}") as Record<string, number>;
const emit = (type: string, event: object) => flushSync(() => { for (const fn of [...(listeners.get(type) ?? [])]) fn(event); });
const fire = (type: string, clientY = 0, pointerId = 1) => emit(type, { clientY, pointerId });
const down = (id: DockCardId, clientY: number) => flushSync(() => props(gripOf(id)!).onPointerDown!({ button: 0, pointerId: 1, clientY, preventDefault: () => {} }));
const drag = (id: DockCardId, from: number, to: number, end = "pointerup") => { down(id, from); fire("pointermove", to); fire(end, to); };
const key = (id: DockCardId, k: string) => {
  let prevented = false;
  flushSync(() => props(gripOf(id)!).onKeyDown!({ key: k, preventDefault: () => { prevented = true; } }));
  return prevented;
};
const press = (label: string) => flushSync(() => props(nodes().find((n) => n.nodeName === "BUTTON" && (n.getAttribute?.("aria-label") ?? n.textContent) === label)!).onClick!({ currentTarget: { closest: () => null } }));
const button = (label: string) => nodes().find((n) => n.nodeName === "BUTTON" && n.textContent === label);
const real300 = (id: DockCardId) => { bodyOf(id).offsetHeight = 300; };

describe("the grip on an open card", () => {
  test("nothing set: every open card has a grip and an untouched body, a folded one has none", () => {
    mount();
    expect(heightOf("work")).toBeUndefined();
    expect(props(bodyOf("work")).style).toBeUndefined();
    expect(props(bodyOf("work")).className).not.toContain("overflow-y-auto");
    expect(props(bodyOf("work")).className).not.toContain("card-scroll-fade");
    expect(bodyOf("work").getAttribute!("data-above")).toBeNull();
    expect(bodyOf("work").getAttribute!("data-below")).toBeNull();
    expect(bodyOf("work").getAttribute!("data-sized")).toBeNull();
    expect(gripOf("work")!.getAttribute!("aria-label")).toBe("Resize Tasks");
    expect(gripOf("work")!.getAttribute!("aria-orientation")).toBe("horizontal");
    expect(gripOf("work")!.getAttribute!("aria-valuemin")).toBe("96");
    expect(gripOf("work")!.getAttribute!("aria-valuemax")).toBe("800");
    expect(gripOf("notes")).toBeUndefined();
  });
  test("a drag starts from the real height, saves at the end only, and gives the page back", () => {
    mount();
    real300("work");
    down("work", 500);
    fire("pointermove", 440);
    expect(heightOf("work")).toBe(240);
    expect(props(bodyOf("work")).className).toContain("overflow-y-auto");
    expect(props(bodyOf("work")).className).toContain("card-scroll-fade");
    expect(bodyOf("work").getAttribute!("data-sized")).toBe("");
    expect(document.body.style.cursor).toBe("row-resize");
    expect(document.body.style.userSelect).toBe("none");
    expect(store.has(CARD_HEIGHTS_KEY)).toBe(false);
    fire("pointerup", 440);
    expect(saved()).toEqual({ work: 240 });
    expect(document.body.style.cursor).toBeUndefined();
    expect(document.body.style.userSelect).toBeUndefined();
    expect(listeners.get("pointermove")!.size).toBe(0);
  });
  test("far down stops at the largest, far up at the smallest; a cancelled drag ends too", () => {
    mount();
    real300("work");
    drag("work", 500, 5000);
    expect(saved()).toEqual({ work: 800 });
    drag("work", 500, -5000, "pointercancel");
    expect(saved()).toEqual({ work: 96 });
    expect(document.body.style.cursor).toBeUndefined();
  });
  test("an automatic card taller than the largest starts from the largest, by pointer and by key", () => {
    g.innerHeight = 800;
    mount();
    bodyOf("work").offsetHeight = 1000;
    draw(); // measured again
    expect(gripOf("work")!.getAttribute!("aria-valuenow")).toBe("640");
    down("work", 500);
    fire("pointermove", 400);
    expect(heightOf("work")).toBe(540);
    fire("pointerup", 400);
    key("work", "Enter");
    key("work", "ArrowDown");
    expect(heightOf("work")).toBe(640);
    key("work", "ArrowUp");
    expect(heightOf("work")).toBe(624);
  });
  test("another pointer neither moves, ends nor cancels a drag", () => {
    mount();
    real300("work");
    down("work", 500);
    fire("pointermove", 520);
    fire("pointermove", 900, 2);
    fire("pointerup", 900, 2);
    fire("pointercancel", 900, 2);
    expect(heightOf("work")).toBe(320);
    expect(store.has(CARD_HEIGHTS_KEY)).toBe(false);
    expect(document.body.style.cursor).toBe("row-resize");
    fire("pointermove", 540);
    expect(heightOf("work")).toBe(340);
    fire("pointerup", 540);
    expect(saved()).toEqual({ work: 340 });
    expect(listeners.get("pointercancel")!.size).toBe(0);
  });
  test("heights another tab saved are shown and kept by the next save here", () => {
    store.set(CARD_HEIGHTS_KEY, '{"work":200}');
    store.set(DOCK_OPEN_KEY, "now");
    mount();
    store.set(CARD_HEIGHTS_KEY, '{"work":400,"now":300}');
    emit("storage", { key: "other" });
    expect(heightOf("work")).toBe(200);
    expect(heightOf("now")).toBeUndefined();
    emit("storage", { key: CARD_HEIGHTS_KEY });
    expect(heightOf("work")).toBe(400);
    expect(heightOf("now")).toBe(300);
    real300("work");
    drag("work", 500, 520);
    expect(saved()).toEqual({ work: 320, now: 300 });
    store.clear();
    emit("storage", { key: null });
    expect(heightOf("now")).toBeUndefined();
    unmount();
    expect(listeners.get("storage")!.size).toBe(0);
  });
  test("a press without a movement sets nothing", () => {
    mount();
    real300("work");
    down("work", 500);
    fire("pointermove", 500);
    fire("pointerup", 500);
    expect(heightOf("work")).toBeUndefined();
    expect(store.has(CARD_HEIGHTS_KEY)).toBe(false);
  });
  test("a card that goes mid-drag gives the cursor and selection back and keeps the height", () => {
    mount();
    real300("work");
    down("work", 500);
    fire("pointermove", 520);
    unmount();
    expect(document.body.style.cursor).toBeUndefined();
    expect(document.body.style.userSelect).toBeUndefined();
    expect(saved()).toEqual({ work: 320 });
    expect(listeners.get("pointerup")!.size).toBe(0);
  });
  test("keys step, reach the limits and go back to automatic; another key is left alone", () => {
    mount();
    real300("work");
    expect(key("work", "ArrowDown")).toBe(true);
    expect(saved()).toEqual({ work: 316 });
    key("work", "ArrowUp");
    key("work", "ArrowUp");
    expect(saved()).toEqual({ work: 284 });
    key("work", "Home");
    expect(saved()).toEqual({ work: 96 });
    key("work", "End");
    expect(saved()).toEqual({ work: 800 });
    expect(key("work", "Tab")).toBe(false);
    key("work", "Enter");
    expect(saved()).toEqual({});
    expect(heightOf("work")).toBeUndefined();
  });
  test("double-click and the menu item go back to automatic; the item is there only with a height", () => {
    store.set(CARD_HEIGHTS_KEY, '{"work":200}');
    mount();
    flushSync(() => props(gripOf("work")!).onDoubleClick!());
    expect(saved()).toEqual({});
    expect(button("Automatic height")).toBeUndefined();
    key("work", "ArrowDown");
    press("Automatic height");
    expect(saved()).toEqual({});
    expect(heightOf("work")).toBeUndefined();
  });
  test("the saved height comes back, clamped to the window and following it", () => {
    store.set(CARD_HEIGHTS_KEY, '{"work":800}');
    g.innerHeight = 600;
    mount();
    expect(heightOf("work")).toBe(480);
    expect(saved()).toEqual({ work: 800 });
    g.innerHeight = 1200;
    fire("resize");
    expect(heightOf("work")).toBe(800);
  });
  test("a folded card has no grip and opens at its height; block or tile keeps it", () => {
    store.set(CARD_HEIGHTS_KEY, '{"notes":220,"now":300}');
    mount();
    expect(gripOf("notes")).toBeUndefined();
    unmount();
    store.set(DOCK_OPEN_KEY, "notes,now");
    mount();
    expect(heightOf("notes")).toBe(220);
    expect(gripOf("notes")).toBeDefined();
    expect(heightOf("now")).toBe(300);
    unmount();
    mount(true, false);
    expect(heightOf("now")).toBe(300);
  });
  test("the grip's pill is seen at rest, and in the ring colour while dragged", () => {
    mount();
    const look = () => props(gripOf("work")!).className;
    expect(look()).not.toContain("opacity-");
    expect(look()).toContain("after:bg-muted-foreground/50");
    real300("work");
    down("work", 500);
    expect(look()).toContain("after:bg-ring");
    expect(look()).not.toContain("after:bg-muted-foreground/50");
    fire("pointerup", 500);
  });
  test("a shortened card marks the hidden edge, and automatic again takes the mark away", () => {
    mount();
    Object.assign(bodyOf("work"), { scrollHeight: 500, clientHeight: 200 });
    key("work", "ArrowDown");
    expect(bodyOf("work").getAttribute!("data-below")).toBe("");
    expect(bodyOf("work").getAttribute!("data-above")).toBeNull();
    flushSync(() => props(gripOf("work")!).onDoubleClick!());
    expect(bodyOf("work").getAttribute!("data-below")).toBeNull();
    expect(props(bodyOf("work")).className).not.toContain("card-scroll-fade");
  });
  test("a folded block's line takes the warning tone only when somebody waits", () => {
    const line = (warn?: boolean) => renderToStaticMarkup(createElement(DockCard, { id: "work", title: "Tasks", meta: "one waits", warn, collapsed: true, onToggle: () => {}, children: null }))
      .match(/title="one waits" class="([^"]*)"/)![1]!;
    expect(line(true)).toContain(TONE_CLASSES.warning.text);
    expect(line(true)).not.toContain("text-muted-foreground");
    expect(line()).toContain("text-muted-foreground");
  });
  test("the drawer has the same grip and height", () => {
    store.set(CARD_HEIGHTS_KEY, '{"work":200}');
    mount(false);
    expect(heightOf("work")).toBe(200);
    expect(gripOf("work")).toBeDefined();
  });
  test("Reset in Customize widgets clears every height", () => {
    store.set(CARD_HEIGHTS_KEY, '{"work":200,"now":300}');
    mount();
    press("Customize widgets");
    press("Reset to default");
    expect(saved()).toEqual({});
    expect(heightOf("work")).toBeUndefined();
  });
  test("both languages name the grip", () => {
    setCurrentLang("id");
    try {
      mount();
      expect(gripOf("work")!.getAttribute!("aria-label")).toStartWith("Ubah tinggi ");
      expect(gripOf("work")!.getAttribute!("title")).toBe("Seret untuk mengubah tinggi, klik dua kali untuk otomatis");
    } finally { setCurrentLang("en"); }
  });
});

describe("the stored heights", () => {
  test("only numbers of known cards count", () => {
    for (const junk of ['"x"', "{", "null", "7"]) {
      store.set(CARD_HEIGHTS_KEY, junk);
      expect(readCardHeights()).toEqual({});
    }
    store.set(CARD_HEIGHTS_KEY, '{"foo":1,"work":"a","now":300}');
    expect(readCardHeights()).toEqual({ now: 300 });
  });
  test("blocked storage reads as nothing and a height still holds for this page view", () => {
    const blocked = () => { throw new Error("blocked"); };
    g.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
    expect(readCardHeights()).toEqual({});
    mount();
    const id = DOCK_CARD_IDS.find((x) => nodes().some((n) => n.getAttribute?.("data-widget") === x) && gripOf(x))!;
    key(id, "End");
    expect(heightOf(id)).toBe(800);
  });
  test("a small window never puts the largest below the smallest", () => {
    expect(clampCardHeight(500, 50)).toBe(96);
    expect(clampCardHeight(5000, 4000)).toBe(900);
  });
});
