import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ShellTab } from "../src/web/components/workspace.shell.tsx";
import { dragBar, landingAt, landingRect, moveTarget, PANE_GAP_PX } from "../src/web/components/workspace.shell.panes.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { isMacPlatform } from "../src/web/lib/terminal.keys.ts";
import { emptyLayout, fits, move, panes, readLayout, rects, select, split, sync, type Layout } from "../src/web/lib/terminal.layout.ts";
import { carriedTerminal, letGoOutside, TERMINAL_DRAG_TYPE } from "../src/web/lib/terminal.drag.ts";
import { onTerminalShow } from "../src/web/lib/terminal.goto.ts";
import { holdTerminal, TERMINAL_CHANNEL, terminalLock } from "../src/web/lib/terminal.window.ts";
import { useShells, type ShellInfo } from "../src/web/lib/workspace.shells.ts";
import { XTERM_URL } from "../src/server/xterm.asset.ts";
import { installTinyDom, layout as dom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";
import { fakeLocks } from "./web.locks.helpers.ts";

const SIZE = { w: 800, h: 600 };
const HEAD = 36;
const ids = (...all: string[]) => all.map((id) => ({ id }));
const where = (l: Layout) => panes(l).map((p) => `${p.tabs.join(",")}:${p.active}${p.id === l.focus ? "*" : ""}`);

describe("where a dragged tab lands", () => {
  const one = sync(emptyLayout(), ids("a", "b", "c"));
  const two = split(one, one.focus, "right", "c"); // a,b | c
  const land = (l: Layout, shell: string, x: number, y: number, size = SIZE, middles: number[] = []) => {
    const drawn = rects(l, size.w, size.h, PANE_GAP_PX).panes;
    return landingAt(l, shell, { x, y }, drawn, Object.fromEntries(drawn.map((p) => [p.id, HEAD])), size, () => middles);
  };
  const [left, right] = panes(two).map((p) => p.id) as [string, string];

  test("a quarter splits, the middle joins, the strip gives the place between tabs", () => {
    expect(land(two, "a", 600, 590)).toEqual({ pane: right, side: "down" });
    expect(land(two, "a", 600, 300)).toEqual({ pane: right, side: "center" });
    expect(land(one, "a", 150, 10, SIZE, [100, 200])).toEqual({ pane: one.focus, side: "center", index: 1 });
  });
  test("where nothing would change, and outside, nothing lands", () => {
    expect(land(two, "c", 600, 300)).toBeNull();
    expect(land(two, "c", 600, 590)).toBeNull(); // the only tab of its part
    expect(land(one, "a", 50, 10, SIZE, [100, 200])).toBeNull();
    expect(land(two, "a", -5, 300)).toBeNull();
  });
  test("320 px wide: no left and right, but up and down", () => {
    const narrow = { w: 320, h: 600 };
    expect([land(one, "a", 5, 300, narrow), land(one, "a", 315, 300, narrow)]).toEqual([null, null]);
    expect(land(one, "a", 160, 590, narrow)).toEqual({ pane: one.focus, side: "down" });
    expect(land(one, "a", 160, 50, narrow)).toEqual({ pane: one.focus, side: "up" });
  });
  test("the lit area is the half it takes", () => {
    expect(landingRect({ x: 10, y: 20, w: 100, h: 200 }, "down")).toEqual({ x: 10, y: 120, w: 100, h: 100 });
    expect(landingRect({ x: 10, y: 20, w: 100, h: 200 }, "center")).toEqual({ x: 10, y: 20, w: 100, h: 200 });
  });
  test("a move goes into the neighbour, else beside; none where it changes nothing", () => {
    expect(moveTarget(two, "a", "right")).toEqual({ pane: right, side: "center" });
    expect(moveTarget(two, "a", "left")).toEqual({ pane: left, side: "left" });
    expect(moveTarget(two, "c", "down")).toBeNull();
    expect(moveTarget(two, "none", "down")).toBeNull();
  });
  test("a bar stops where a part would get too small", () => {
    const bar = (two.root as { id: string }).id;
    const length = SIZE.w - PANE_GAP_PX;
    const far = dragBar(two, bar, 5, length, SIZE);
    expect(fits(far, SIZE.w, SIZE.h, PANE_GAP_PX)).toBe(true);
    expect(Math.round(rects(far, SIZE.w, SIZE.h, PANE_GAP_PX).panes[0]!.w)).toBeLessThan(243);
    expect(dragBar(two, "gone", 5, length, SIZE)).toBe(two);
  });
});

// The whole tab in the tiny page, with a counted xterm in place of the real one.
type El = HTMLElement & { childNodes: El[] };
type Handlers = Record<string, (e: unknown) => void>;
const made: { el: El | null; gone: boolean; focused: number }[] = [];
const items: ShellInfo[] = [];
let listFails = false;
let startFails = false;
let phone = false;
let root: Root | null = null;
let box: El;
const undo: (() => void)[] = [];
const locks = fakeLocks();
const sent: object[] = [];
const heard = new Map<string, Set<(f: unknown) => void>>();
const socket = {
  shSend: (f: object) => (sent.push(f), true), shSubscribe: () => true, shUnsubscribe() {}, shRefresh() {}, fsSubscribe() {}, fsUnsubscribe() {},
  on: (type: string, fn: (f: unknown) => void) => { const all = heard.get(type) ?? new Set(); heard.set(type, all.add(fn)); return () => all.delete(fn); },
} as never;
const shell = (id: string, over: Partial<ShellInfo> = {}): ShellInfo => ({ id, root: "proj", title: id, command: null, startedAt: "2026-12-11T00:00:00Z", state: "running", ports: [], ...over });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

const propsOf = (el: El) => Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as Handlers;
const every = (el: El, is: (e: El) => boolean): El[] => el.childNodes.flatMap((c) => (c.nodeType === 1 ? [...(is(c) ? [c] : []), ...every(c, is)] : []));
const attr = (name: string, value?: string) => every(box, (e) => (value === undefined ? e.hasAttribute(name) : e.getAttribute(name) === value));
const area = () => attr("data-terminal-area")[0]!;
const strips = () => attr("role", "tablist").map((s) => every(s, (e) => e.hasAttribute("data-shell")).map((e) => e.getAttribute("data-shell")).join(","));
const views = () => every(box, (e) => /^Terminal /.test(e.getAttribute("aria-label") ?? "") && e.tagName === "DIV");
const inView = () => views().filter((v) => !v.hasAttribute("hidden")).map((v) => v.getAttribute("aria-label")!.slice(9));

function Tab() { return <ShellTab socket={socket} shells={useShells(socket, "proj", true, true)} />; }
async function open() {
  box = tinyBox() as El;
  root = createRoot(box);
  await act(async () => root!.render(<Tab />));
  await settle();
}
const key = async (code: string, k: string, over: object = {}, target = "TEXTAREA") => {
  const taken = { is: false };
  const e = { type: "keydown", code, key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...over };
  await act(async () => propsOf(area()).onKeyDownCapture!({ ...e, nativeEvent: e, target: { tagName: target }, preventDefault() { taken.is = true; }, stopPropagation() {} }));
  await settle();
  return taken.is;
};
/** A drag that ended inside the browser window and was taken by nothing. */
const ended = (over: object = {}) => ({ screenX: 300, screenY: 300, dataTransfer: { dropEffect: "none" }, ...over });
const SPLIT = isMacPlatform() ? { metaKey: true } : { ctrlKey: true, shiftKey: true };
const splitKey = () => key("KeyD", "d", SPLIT);

beforeAll(() => {
  undo.push(installTinyDom(), stubDialog());
  const g = globalThis as Record<string, unknown>;
  const put = (name: string, value: unknown) => { const old = Object.getOwnPropertyDescriptor(g, name); Object.defineProperty(g, name, { value, configurable: true, writable: true }); undo.push(() => { if (old) Object.defineProperty(g, name, old); else delete g[name]; }); };
  const store = new Map<string, string>();
  put("screen", { availWidth: 1440, availHeight: 900 });
  put("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, locks: locks.locks });
  put("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() });
  const tab = new Map<string, string>();
  put("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v) });
  put("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { screenX: 0, screenY: 0, outerWidth: 1000, outerHeight: 800 });
  put("MutationObserver", class { observe() {} disconnect() {} });
  put("matchMedia", (q: string) => ({ matches: q.includes("max-width") && phone, addEventListener() {}, removeEventListener() {} }));
  put("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  put("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t", readOnly: false });
    if (init?.method === "POST") {
      if (startFails) return Response.json({ error: "no more terminals" }, { status: 500 });
      const s = shell(`n${items.length}`);
      items.push(s);
      return Response.json(s);
    }
    if (init?.method === "DELETE") { items.splice(items.findIndex((i) => url.endsWith(`&id=${i.id}`)), 1); return Response.json({ closed: true }); }
    return listFails ? Response.json({ error: "busy" }, { status: 503 }) : Response.json({ items: [...items] });
  });
  const width = dom.clientWidth;
  dom.clientWidth = () => SIZE.w;
  const create = document.createElement;
  document.createElement = ((name: string) => Object.assign(create(name), { clientHeight: SIZE.h, offsetHeight: HEAD, getContext: () => null, remove() {} })) as never;
  undo.push(() => { dom.clientWidth = width; document.createElement = create; });
  resetSession();
  mock.module(XTERM_URL, () => ({
    Terminal: class {
      own = { el: null as El | null, gone: false, focused: 0 };
      cols = 80; rows = 24; options = {}; buffer = { active: { type: "normal" } };
      constructor() { made.push(this.own); }
      open(el: El) { this.own.el = el; }
      focus() { this.own.focused = Date.now() + made.reduce((n, m) => n + m.focused, 1); }
      dispose() { this.own.gone = true; }
      attachCustomKeyEventHandler() {} onData() { return { dispose() {} }; } onBinary() { return { dispose() {} }; }
      getSelection() { return ""; } resize() {} reset() {} write() {} selectAll() {} clear() {} paste() {}
    },
  }));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  made.length = 0;
  sent.length = 0;
  listFails = startFails = phone = false;
  localStorage.clear();
});
afterAll(() => { resetSession(); undo.reverse().forEach((f) => f()); });

const start = async (...all: ShellInfo[]) => { items.splice(0, items.length, ...all); await open(); };
const lastFocused = () => [...made].sort((a, b) => b.focused - a.focused)[0]!.el!.getAttribute("aria-label");

describe("the split Terminal tab", () => {
  test("one part looks as before: one strip, a New button with its word, no bar", async () => {
    await start(shell("a"), shell("b"));
    expect([strips(), inView(), attr("role", "separator").length]).toEqual([["a,b"], ["a"], 0]);
    expect(every(box, (e) => e.tagName === "BUTTON" && e.textContent === "New").length).toBe(1);
    expect(attr("data-landing").length).toBe(0);
  });

  test("split right: the new terminal is in the right half with the keyboard, the left one is not drawn anew", async () => {
    await start(shell("a"));
    const before = views()[0];
    expect(await splitKey()).toBe(true);
    expect([strips(), inView(), lastFocused()]).toEqual([["a", "n1"], ["a", "n1"], "Terminal n1"]);
    expect([views()[0] === before, made.length, made[0]!.gone]).toEqual([true, 2, false]);
    expect(attr("role", "separator").length).toBe(1);
    expect(sent.filter((f) => (f as { type: string }).type === "shin")).toEqual([]);
  });

  test("dragged to the lower quarter of another part: it lights up, then sits there, with the same element and xterm", async () => {
    await start(shell("a"), shell("api"));
    await splitKey();
    const node = views().find((v) => v.getAttribute("aria-label") === "Terminal api");
    const count = made.length;
    const data = new Map<string, string>();
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, preventDefault() {}, dataTransfer: { setData: (k: string, v: string) => data.set(k, v), types: [...data.keys()], dropEffect: "none" }, currentTarget: area(), relatedTarget: null });
    const drag = () => act(async () => propsOf(attr("data-shell", "api")[0]!).onDragStart!(at(0, 0)));
    const over = (x: number, y: number) => act(async () => propsOf(area()).onDragOver!(at(x, y)));
    await drag();
    expect([...data.keys()]).toEqual([TERMINAL_DRAG_TYPE, `${TERMINAL_DRAG_TYPE}.api`]); // no plain text: a text box takes nothing
    await over(600, 590);
    expect(attr("data-landing", "area").length).toBe(1);
    await act(async () => propsOf(attr("data-shell", "api")[0]!).onDragEnd!(ended())); // Escape, or let go outside
    expect([attr("data-landing").length, strips()]).toEqual([0, ["a,api", "n2"]]);
    await drag();
    await over(600, 590);
    await act(async () => propsOf(area()).onDrop!(at(600, 590)));
    await settle();
    expect([strips(), inView(), attr("data-landing").length]).toEqual([["a", "n2", "api"], ["a", "api", "n2"], 0]);
    expect([views().find((v) => v.getAttribute("aria-label") === "Terminal api") === node, made.length, made.some((m) => m.gone)]).toEqual([true, count, false]);
    expect(lastFocused()).toBe("Terminal api");
    expect(attr("role", "status")[0]!.textContent).toBe("Moved api down");
  });

  test("the only other terminal ends during a drag: the dragged tab hears the end and is whole again", async () => {
    await start(shell("a"), shell("b"));
    const tab = () => attr("data-shell", "a")[0]!;
    await act(async () => propsOf(tab()).onDragStart!({ dataTransfer: { setData() {} } }));
    expect(tab().getAttribute("class")).toContain("opacity-50");
    items.splice(1, 1);
    await act(async () => heard.get("sh.list")!.forEach((f) => f({ root: "proj", items: [...items] })));
    await act(async () => propsOf(tab()).onDragEnd!(ended()));
    expect(tab().getAttribute("class")).not.toContain("opacity-50");
  });

  test("the move key waits for an arrow; join brings all back to one part; no xterm is made again", async () => {
    await start(shell("a"), shell("b"));
    await key("KeyK", "k", { altKey: true, shiftKey: true });
    expect(await key("ArrowDown", "ArrowDown")).toBe(true);
    expect(strips()).toEqual(["b", "a"]);
    await key("KeyX", "x", { altKey: true, shiftKey: true });
    expect([strips().length, made.length]).toEqual([1, 2]);
    expect(await key("ArrowDown", "ArrowDown")).toBe(false); // nothing waits any more: the shell's own key
  });

  test("Ctrl+D is the shell's own; a name being typed takes no terminal key", async () => {
    await start(shell("a"));
    expect(await key("KeyD", "d", { ctrlKey: true })).toBe(false);
    expect(await key("KeyD", "d", SPLIT, "INPUT")).toBe(false);
    expect(strips()).toEqual(["a"]);
  });

  test("the last tab of a part closed: the part is gone", async () => {
    await start(shell("a"));
    await splitKey();
    await act(async () => press(box, "Close n1"));
    await settle();
    expect([strips(), inView(), attr("role", "separator").length]).toEqual([["a"], ["a"], 0]);
  });

  test("a failed start shows the error and leaves no empty half", async () => {
    await start(shell("a"));
    startFails = true;
    await splitKey();
    expect(strips()).toEqual(["a"]);
    expect(attr("role", "alert")[0]!.textContent).toContain("Couldn't start a terminal.");
  });

  test("after a reload the arrangement is back, also when the list fails at first; it is never overwritten by an empty one", async () => {
    await start(shell("a"));
    await splitKey();
    const kept = readLayout("proj");
    expect(where(kept)).toEqual(["a:a", "n1:n1*"]);
    await act(async () => root!.unmount());
    listFails = true;
    await open();
    expect([readLayout("proj"), attr("role", "alert").length, strips()]).toEqual([kept, 1, [""]]);
    listFails = false;
    await act(async () => heard.get("connection")!.forEach((f) => f({ up: true })));
    await settle();
    expect([strips(), readLayout("proj")]).toEqual([["a", "n1"], kept]);
  });

  test("on a phone one terminal at a time with every tab in one strip; the arrangement is kept", async () => {
    await start(shell("a"));
    await splitKey();
    const kept = readLayout("proj");
    await act(async () => root!.unmount());
    phone = true;
    await open();
    expect([strips(), inView(), attr("role", "separator").length]).toEqual([["a,n1"], ["n1"], 0]);
    await act(async () => propsOf(attr("id", "shell-tab-a")[0]!).onClick!({}));
    expect([inView(), panes(readLayout("proj")).length]).toEqual([["a"], 2]);
    expect(where(select(readLayout("proj"), "n1"))).toEqual(where(kept));
  });

  test("a terminal an agent opens leaves the focus and the shown tabs, and its tab is marked", async () => {
    await start(shell("a"));
    await splitKey();
    items.push(shell("x", { owner: { managerId: "m", name: "kiwi" } }));
    await act(async () => heard.get("sh.list")!.forEach((f) => f({ root: "proj", items: [...items] })));
    await settle();
    expect([inView(), lastFocused(), attr("data-marker", "activity").length]).toEqual([["a", "n1"], "Terminal n1", 1]);
  });
});

describe("the strip's split button", () => {
  const buttons = () => attr("aria-label", "Split terminal").filter((e) => e.tagName === "BUTTON");
  const menus = () => every(box, (e) => e.getAttribute("role") === "menu" && e.getAttribute("aria-label") === "Split terminal");
  const entries = () => every(menus()[0]!, (e) => e.getAttribute("role") === "menuitem");
  const entry = (name: string) => entries().find((e) => e.textContent.startsWith(name))!;
  const focusedButtons: El[] = [];
  /** A click on the split button of the `n`-th strip; the button records each time it gets the focus back. */
  const openMenu = async (n = 0) => {
    const button = buttons()[n]!;
    button.focus = () => void focusedButtons.push(button);
    await act(async () => propsOf(button).onClick!({ currentTarget: button }));
    return button;
  };
  const choose = async (name: string, times = 1) => {
    const el = entry(name);
    await act(async () => { for (let i = 0; i < times; i++) propsOf(el).onClick!({}); });
    await settle();
  };

  beforeAll(() => {
    // The native popover, as far as the menu uses it: closing it (Escape, or a choice) tells the toggle handler afterwards.
    const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
    Object.assign(proto, {
      matches: () => false, showPopover() {},
      hidePopover(this: El) { queueMicrotask(() => propsOf(this).onToggle?.({ newState: "closed" })); },
    });
    Object.assign(globalThis, { innerWidth: SIZE.w, innerHeight: SIZE.h });
    undo.push(() => { delete proto.matches; delete proto.showPopover; delete proto.hidePopover; const g = globalThis as Record<string, unknown>; delete g.innerWidth; delete g.innerHeight; });
  });
  afterEach(() => { focusedButtons.length = 0; });

  test("it opens a menu with exactly the two splits and their keys", async () => {
    await start(shell("a"));
    expect([buttons().length, menus().length]).toEqual([1, 0]);
    await openMenu();
    const hint = isMacPlatform() ? ["⌘D", "⌘⇧D"] : ["Ctrl+Shift+D", "Ctrl+Shift+E"];
    expect(entries().map((e) => e.textContent)).toEqual([`Split right${hint[0]}`, `Split down${hint[1]}`]);
    expect(every(menus()[0]!, (e) => e.getAttribute("role") === "separator").length).toBe(0);
  });

  test("with three parts, each has its own button and splits its own terminal, not the focused one", async () => {
    dom.clientWidth = () => 1600;
    try {
      await start(shell("a"));
      await splitKey();
      await splitKey();
      expect([strips(), buttons().length, lastFocused()]).toEqual([["a", "n1", "n2"], 3, "Terminal n2"]);
      await openMenu(1);
      await choose("Split down");
      expect([where(readLayout("proj")), lastFocused()]).toEqual([["a:a", "n1:n1", "n3:n3*", "n2:n2"], "Terminal n3"]);
    } finally {
      dom.clientWidth = () => SIZE.w;
    }
  });

  test("no room to the right: that entry is off and says why, the other one works", async () => {
    dom.clientWidth = () => 300;
    try {
      await start(shell("a"));
      await openMenu();
      expect(entries().map((e) => [e.hasAttribute("disabled"), e.getAttribute("title")])).toEqual([[true, "Not enough room"], [false, null]]);
      await choose("Split down");
      expect(strips()).toEqual(["a", "n1"]);
    } finally {
      dom.clientWidth = () => SIZE.w;
    }
  });

  test("none on a phone, and none without a terminal", async () => {
    await start();
    expect(buttons().length).toBe(0);
    await act(async () => root!.unmount());
    phone = true;
    await start(shell("a"));
    expect([strips(), buttons().length]).toEqual([["a"], 0]);
  });

  test("Escape closes the menu and puts the focus back on the button", async () => {
    await start(shell("a"));
    const button = await openMenu();
    await act(async () => (menus()[0] as unknown as { hidePopover(): void }).hidePopover());
    expect([menus().length, focusedButtons, strips()]).toEqual([0, [button], ["a"]]);
  });

  test("a choice, even made twice at once, opens one terminal beside it with the focus", async () => {
    await start(shell("a"));
    await openMenu();
    await choose("Split right", 2);
    expect([strips(), menus().length, lastFocused()]).toEqual([["a", "n1"], 0, "Terminal n1"]);
  });
});

describe("a terminal in a window of its own", () => {
  const WINDOW = "Move to a new window";
  const button = () => attr("aria-label", WINDOW).filter((e) => e.tagName === "BUTTON");
  const places = () => attr("data-away").map((e) => e.textContent);
  const wins: { url: string; features?: string; closed: boolean; fronts: number }[] = [];
  let blocks = false;
  let held: ReturnType<typeof holdTerminal>[] = [];
  const letGo = async () => { for (const h of held.splice(0)) h.bringBack(); await act(() => Bun.sleep(20)); };
  /** The page in the window takes the terminal. */
  const arrive = async (id: string) => {
    const channel = new BroadcastChannel(TERMINAL_CHANNEL);
    held.push(holdTerminal({ root: "proj", shell: id }, { locks: locks.locks, channel, close: () => channel.close() }));
    await act(() => Bun.sleep(20));
  };
  beforeAll(() => {
    (window as unknown as { open: unknown }).open = (url: string, _name: string, features?: string) => {
      if (blocks) return null;
      const w = { url, features, closed: false, fronts: 0, location: { href: url }, focus() { w.fronts++; }, close() { w.closed = true; } };
      wins.push(w);
      return w;
    };
  });
  afterEach(async () => { await letGo(); for (const w of wins.splice(0)) w.closed = true; blocks = false; });

  test("the button opens it as large as its part; the part turns into the place it left only once the window has it", async () => {
    await start(shell("a"), shell("b"));
    await act(async () => press(box, WINDOW));
    expect([wins.map((w) => [w.url, w.features]), places(), inView()]).toEqual([[["#/terminal?root=proj&shell=a&pop=1", "popup,width=800,height=600"]], [], ["a"]]);
    await arrive("a");
    expect([places(), inView(), button().length]).toEqual([["In another windowShow the windowBring it back"], [], 0]);
    expect([attr("data-marker", "away").length, strips()]).toEqual([1, ["a,b"]]);
    await act(async () => press(box, "Show the window"));
    expect([wins.length, wins[0]!.fronts]).toEqual([1, 1]);
    await act(async () => propsOf(attr("id", "shell-tab-b")[0]!).onClick!({}));
    expect([places(), inView(), button().length]).toEqual([[], ["b"], 1]);
  });

  test("while it is away its xterm lives on out of sight: no focus, no size, no answer", async () => {
    await start(shell("a"));
    const node = views()[0];
    await arrive("a");
    const { focused } = made[0]!;
    sent.length = 0;
    await act(async () => heard.get("sh.size")!.forEach((f) => f({ id: "a", cols: 90, rows: 20, holder: null })));
    await act(async () => propsOf(attr("id", "shell-tab-a")[0]!).onClick!({}));
    expect([sent, made[0]!.focused, made[0]!.gone, views()[0] === node]).toEqual([[], focused, false, true]);
  });

  test("the window ends by itself: back in its part, and the keyboard stays where it was", async () => {
    await start(shell("a"));
    let free = () => {};
    void locks.locks.request(terminalLock({ root: "proj", shell: "a" }), {}, () => new Promise<void>((r) => { free = r; }));
    const here = new BroadcastChannel(TERMINAL_CHANNEL);
    here.postMessage({ type: "here", root: "proj", shell: "a" });
    await act(() => Bun.sleep(20));
    here.close();
    expect(places().length).toBe(1);
    const { focused } = made[0]!;
    await act(async () => { free(); await Bun.sleep(20); });
    expect([places(), inView(), made[0]!.focused]).toEqual([[], ["a"], focused]);
  });

  test("Bring it back: it is back, and whoever shows terminals is asked for it", async () => {
    const asked: (string | null)[] = [];
    const off = onTerminalShow((id) => asked.push(id));
    await start(shell("a"));
    await arrive("a");
    await act(async () => { press(box, "Bring it back"); await Bun.sleep(20); });
    off();
    expect([places(), inView(), asked, held[0]!.place()]).toEqual([[], ["a"], ["a"], "back"]);
  });

  test("opened by another tab: only Bring it back, and it brings it back", async () => {
    await start(shell("b"));
    await arrive("b");
    expect(places()).toEqual(["In another windowBring it back"]);
    await act(async () => { press(box, "Bring it back"); await Bun.sleep(20); });
    expect([places(), inView()]).toEqual([[], ["b"]]);
  });

  describe("blocked", () => {
    const text = "The browser blocked the window. Allow pop-ups for this page.";
    const says = () => document.body.textContent!.split(text).length - 1;
    const openIt = () => act(async () => press(document.body, "Open window"));
    let found: typeof document.getElementById;
    beforeAll(() => { // the notice's button looks for the terminal's tab
      found = document.getElementById;
      document.getElementById = ((id: string) => attr("id", id)[0] ?? null) as never;
    });
    afterAll(() => { document.getElementById = found; });
    const blockedPress = async () => {
      await start(shell("a"));
      blocks = true;
      await act(async () => press(box, WINDOW));
    };

    test("one notice, and nothing moves", async () => {
      await blockedPress();
      await act(async () => press(box, WINDOW));
      expect([says(), places(), inView()]).toEqual([1, [], ["a"]]);
    });

    test("its button opens the window, as large as the part is then; still blocked, the same notice stays", async () => {
      await blockedPress();
      await openIt();
      expect([says(), wins.length]).toEqual([1, 0]);
      await splitKey(); // the part is half as wide now
      blocks = false;
      await openIt();
      expect([says(), wins.map((w) => w.features)]).toEqual([0, ["popup,width=640,height=600"]]); // the narrowest window there is, no longer the whole 800
    });

    test("the terminal was closed meanwhile: the button does nothing", async () => {
      await blockedPress();
      blocks = false;
      items.splice(0, 1);
      await act(async () => heard.get("sh.list")!.forEach((f) => f({ root: "proj", items: [] })));
      await openIt();
      expect([wins.length, says()]).toEqual([0, 0]);
    });
  });

  test("the key does the same; on a phone there is no button, no entry, and the key is the shell's own", async () => {
    const press = () => key("KeyO", "o", { altKey: true, shiftKey: true });
    const menu = async () => {
      await act(async () => propsOf(attr("data-shell", "a")[0]!).onContextMenu!({ preventDefault() {}, clientX: 1, clientY: 1 }));
      return attr("role", "menuitem").map((e) => e.textContent).filter((l) => l.startsWith(WINDOW)).length;
    };
    await start(shell("a"));
    expect([await press(), wins.length, await menu()]).toEqual([true, 1, 1]);
    await act(async () => root!.unmount());
    phone = true;
    await start(shell("a"));
    expect([await press(), wins.length, button().length, await menu()]).toEqual([false, 1, 0, 0]);
  });

  describe("dragged out and back in", () => {
    const NOTICE = "Let go outside: open it in its own window?";
    const OUT = { screenX: 1500, screenY: 400 };
    const type = (id: string) => `${TERMINAL_DRAG_TYPE}.${id}`;
    const event = (id: string, x: number, y: number) => {
      const e = { clientX: x, clientY: y, taken: false, preventDefault() { e.taken = true; }, dataTransfer: { types: [TERMINAL_DRAG_TYPE, type(id)], dropEffect: "none", setData() {} }, currentTarget: area(), relatedTarget: null };
      return e;
    };
    /** Drags the tab `id` of this page and lets it go; `over`: how the browser tells the end. */
    const throwOut = async (id: string, over: object = OUT) => {
      await act(async () => propsOf(attr("data-shell", id)[0]!).onDragStart!(event(id, 10, 10)));
      await act(async () => propsOf(attr("data-shell", id)[0]!).onDragEnd!(ended(over)));
    };
    /** The tiny page's window hears nothing by itself: `fire` tells its listeners of a drag with these types over the chat, at 300,300 of the screen. */
    const withWindow = async (run: (fire: (name: string, types: string[]) => Promise<void>) => Promise<void>) => {
      const { addEventListener, removeEventListener } = window;
      const ears = new Map<string, Set<(e: unknown) => void>>();
      Object.assign(window, {
        addEventListener: (name: string, f: (e: unknown) => void) => ears.set(name, (ears.get(name) ?? new Set()).add(f)),
        removeEventListener: (name: string, f: (e: unknown) => void) => ears.get(name)?.delete(f),
      });
      const chat = { closest: () => ({ getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 600 }) }) };
      try {
        await run((name, types) => act(async () => [...(ears.get(name) ?? [])].forEach((f) => f({ target: chat, screenX: 300, screenY: 300, preventDefault() {}, dataTransfer: { types, dropEffect: "none" } }))));
      } finally { Object.assign(window, { addEventListener, removeEventListener }); }
    };
    /** Drags the tab `id` of this page onto the chat and lets it go there. */
    const onChat = (id: string) => withWindow(async (fire) => {
      await act(async () => propsOf(attr("data-shell", id)[0]!).onDragStart!(event(id, 10, 10)));
      await fire("drop", [TERMINAL_DRAG_TYPE, type(id)]);
      await act(async () => propsOf(attr("data-shell", id)[0]!).onDragEnd!(ended({ dataTransfer: { dropEffect: "move" } })));
    });
    const says = (text: string) => document.body.textContent!.split(text).length - 1;
    const pressed = (is: boolean) => Object.assign(navigator, { userActivation: { isActive: is } });
    /** Drags a terminal of another window over the panel and lets it go there: what was lit, and whether the panel took it. */
    const bring = async (id: string, x: number, y: number) => {
      const over = event(id, x, y);
      await act(async () => propsOf(area()).onDragOver!(over));
      const lit = attr("data-landing").length;
      if (over.taken) await act(async () => { propsOf(area()).onDrop!(event(id, x, y)); await Bun.sleep(30); });
      return { lit, taken: over.taken, left: attr("data-landing").length };
    };
    beforeAll(() => { // the notice's button looks for the terminal's tab
      const { getElementById } = document;
      document.getElementById = ((id: string) => attr("id", id)[0] ?? null) as never;
      undo.push(() => { document.getElementById = getElementById; });
    });
    afterEach(() => { delete (navigator as { userActivation?: unknown }).userActivation; });

    test("the only terminal, let go outside: its window opens a little above and left of the pointer", async () => {
      await start(shell("a"));
      await throwOut("a");
      expect(wins.map((w) => w.features)).toEqual(["popup,width=800,height=600,left=1460,top=384"]);
    });

    test("let go inside, taken by something, or at a point the browser does not tell: nothing", async () => {
      await start(shell("a"));
      for (const over of [{}, { ...OUT, dataTransfer: { dropEffect: "move" } }, { screenX: 0, screenY: 0 }]) await throwOut("a", over);
      expect([wins.length, says(NOTICE)]).toEqual([0, 0]);
      const win = { screenX: -500, screenY: 0, outerWidth: 400, outerHeight: 300 }; // on a screen at the left
      expect(letGoOutside(ended({ screenX: -450, screenY: 0 }) as never, win)).toBeNull();
      expect(letGoOutside(ended({ screenX: -100, screenY: 0 }) as never, win)).toEqual({ x: -100, y: 0 });
    });

    for (const slow of [true, false]) {
      test(`${slow ? "too slow" : "blocked"}: one notice, whose button opens it at the same place`, async () => {
        await start(shell("a"));
        pressed(!slow);
        blocks = !slow;
        await throwOut("a");
        expect([wins.length, says(NOTICE), says("The browser blocked")]).toEqual([0, 1, 0]);
        blocks = false;
        await act(async () => press(document.body, "Open window"));
        expect([wins.map((w) => w.features), says(NOTICE)]).toEqual([["popup,width=800,height=600,left=1460,top=384"], 0]);
      });
    }

    test("away already: its window comes to the front, also after a slow drag", async () => {
      await start(shell("a"));
      await act(async () => press(box, WINDOW));
      await arrive("a");
      pressed(false);
      await throwOut("a");
      expect([wins.length, wins[0]!.fronts, says(NOTICE)]).toEqual([1, 1, 0]);
    });

    test("away in a window another tab opened: let go outside or on the chat, nothing happens", async () => {
      await start(shell("foreign")); // no other test opens this one: the tab's storage outlives a test
      await arrive("foreign");
      for (const active of [true, false]) { pressed(active); await throwOut("foreign"); }
      await onChat("foreign");
      await act(() => Bun.sleep(30));
      expect([wins.length, held[0]!.place(), places().length, says(NOTICE), says("The browser blocked")]).toEqual([0, "mine", 1, 0, 0]);
    });

    test("a drop on the chat that is blocked: the notice has the button, which opens it at the same corner, and never one that is closed", async () => {
      await start(shell("a"), shell("b"));
      const openButton = () => propsOf(every(document.body as unknown as El, (e) => e.tagName === "BUTTON" && e.textContent === "Open window")[0]!).onClick!;
      blocks = true;
      await onChat("a");
      expect([wins.length, says("The browser blocked")]).toEqual([0, 1]);
      blocks = false;
      const click = openButton();
      await act(async () => { click({}); click({}); });
      expect([wins.map((w) => w.features), says("The browser blocked")]).toEqual([["popup,width=800,height=600,left=260,top=284"], 0]);
      blocks = true;
      await onChat("b");
      blocks = false;
      const late = openButton();
      items.splice(1, 1);
      await act(async () => heard.get("sh.list")!.forEach((f) => f({ root: "proj", items: [...items] })));
      await act(async () => late({}));
      expect(wins.length).toBe(1);
    });

    test("its end was lost, then a file is dragged over the page: the tab is no longer the dragged one", async () => {
      await start(shell("a"), shell("b"));
      await withWindow(async (fire) => {
        await act(async () => propsOf(attr("data-shell", "a")[0]!).onDragStart!(event("a", 10, 10)));
        const dim = () => attr("data-shell", "a")[0]!.getAttribute("class")!.includes("opacity-50");
        await fire("dragenter", [TERMINAL_DRAG_TYPE, type("a")]);
        expect(dim()).toBe(true);
        await fire("dragenter", ["Files"]);
        expect(dim()).toBe(false);
      });
    });

    test("the dragged terminal closes meanwhile: the landing area goes at once, and a drop does nothing", async () => {
      await start(shell("a"), shell("b"));
      await act(async () => propsOf(attr("data-shell", "b")[0]!).onDragStart!(event("b", 10, 10)));
      await act(async () => propsOf(area()).onDragOver!(event("b", 790, 300)));
      expect(attr("data-landing").length).toBe(1);
      items.splice(1, 1);
      await act(async () => heard.get("sh.list")!.forEach((f) => f({ root: "proj", items: [...items] })));
      expect(attr("data-landing").length).toBe(0);
      const kept = readLayout("proj");
      await act(async () => propsOf(area()).onDrop!(event("b", 790, 300)));
      expect([strips(), readLayout("proj"), attr("data-landing").length]).toEqual([["a"], kept, 0]);
    });

    describe("the area a terminal comes back to", () => {
      const WORDS = "Drop to bring it back here";
      const lit = () => attr("data-landing", "area").map((e) => [e.textContent, e.getAttribute("class")!.includes("border-dashed")]);
      const unseen = () => attr("data-away").map((e) => e.getAttribute("class")!.split(" ").includes("invisible"));
      const over = (id: string, y = 590, x = 400) => act(async () => propsOf(area()).onDragOver!(event(id, x, y)));
      const away = async () => { await start(shell("a"), shell("b")); await arrive("a"); };
      afterEach(() => setCurrentLang("en"));

      test("from its window: words, the notice behind out of sight; both as before once the drag leaves", async () => {
        await away();
        await over("a");
        expect([lit(), unseen()]).toEqual([[[WORDS, true]], [true]]);
        await act(async () => propsOf(area()).onDragLeave!(event("a", 400, 590)));
        expect([lit(), unseen()]).toEqual([[], [false]]);
        await over("a");
        await act(async () => { propsOf(area()).onDrop!(event("a", 400, 590)); await Bun.sleep(30); });
        expect([lit(), places()]).toEqual([[], []]);
      });

      test("in Indonesian", async () => {
        setCurrentLang("id");
        await away();
        await over("a");
        expect(lit()).toEqual([["Lepaskan untuk mengembalikannya ke sini", true]]);
      });

      test("a tab of this panel, also one that is away: the plain area without words", async () => {
        await away();
        await act(async () => propsOf(attr("data-shell", "a")[0]!).onDragStart!(event("a", 10, 10)));
        await over("a");
        expect([lit(), unseen()]).toEqual([[["", false]], [false]]);
      });

      for (const [name, w, h] of [["narrow", 200, 600], ["low", 800, 80]] as const) {
        test(`a ${name} area: only the icon, the words for screen readers`, async () => {
          const create = document.createElement;
          document.createElement = ((tag: string) => Object.assign(create(tag), { clientHeight: h })) as never;
          dom.clientWidth = () => w;
          try {
            await away();
            await over("a", h / 2, w / 2);
            const words = every(attr("data-landing", "area")[0]!, (e) => e.textContent === WORDS && e.tagName === "SPAN");
            expect(words.map((e) => e.getAttribute("class"))).toEqual(["sr-only"]);
          } finally { dom.clientWidth = () => SIZE.w; document.createElement = create; }
        });
      }
    });

    test("on a phone no tab can be dragged", async () => {
      phone = true;
      await start(shell("a"), shell("b"));
      expect(propsOf(attr("data-shell", "a")[0]!).onDragStart).toBeUndefined();
    });

    test("the window's bar on a half: that half is lit, then it is there and back from its window", async () => {
      const asked: (string | null)[] = [];
      const off = onTerminalShow((id) => asked.push(id));
      await start(shell("a"), shell("b"));
      await arrive("b");
      expect(await bring("b", 790, 300)).toEqual({ lit: 1, taken: true, left: 0 });
      off();
      expect([strips(), places(), asked, held[0]!.place()]).toEqual([["a", "b"], [], ["b"], "back"]);
    });

    test("the bar on a panel with one terminal: back, and the layout is unchanged", async () => {
      await start(shell("a"));
      await arrive("a");
      const kept = readLayout("proj");
      expect(await bring("a", 790, 300)).toEqual({ lit: 1, taken: true, left: 0 });
      expect([readLayout("proj"), places(), held[0]!.place()]).toEqual([kept, [], "back"]);
    });

    test("a panel too narrow for its parts takes it back and keeps them", async () => {
      await start(shell("a"));
      await splitKey();
      await arrive("a");
      await act(async () => root!.unmount());
      dom.clientWidth = () => 300;
      try {
        await open();
        const tabs = () => panes(readLayout("proj")).map((p) => p.tabs);
        expect([tabs(), strips()]).toEqual([[["a"], ["n1"]], ["a,n1"]]);
        expect((await bring("a", 290, 300)).taken).toBe(true);
        expect([tabs(), held[0]!.place()]).toEqual([[["a"], ["n1"]], "back"]);
      } finally { dom.clientWidth = () => SIZE.w; }
    });

    test("another project's terminal, or a file: no landing, no drop", async () => {
      await start(shell("a"), shell("b"));
      expect(await bring("zz", 790, 300)).toEqual({ lit: 0, taken: false, left: 0 });
      expect([carriedTerminal(["Files"], ["a"]), carriedTerminal([type("sh-ab")], ["sh-a", "SH-AB"])]).toEqual([null, "SH-AB"]); // the browser writes a type in lower case
    });

    test("a tab of a second dashboard, not away: it only goes to that place; where nothing changes it is taken all the same", async () => {
      await start(shell("a"), shell("b"));
      expect((await bring("b", 790, 300)).lit).toBe(1);
      expect([strips(), wins.length]).toEqual([["a", "b"], 0]);
      expect(await bring("b", 600, 300)).toEqual({ lit: 0, taken: true, left: 0 });
    });

    test("the bar leaves the panel again: nothing stays lit, and it stays in its window", async () => {
      await start(shell("a"), shell("b"));
      await arrive("b");
      await act(async () => propsOf(area()).onDragOver!(event("b", 790, 300)));
      expect(attr("data-landing").length).toBe(1);
      await act(async () => propsOf(area()).onDragLeave!(event("b", 790, 300)));
      expect([attr("data-landing").length, strips(), held[0]!.place()]).toEqual([0, ["a,b"], "mine"]);
    });
  });
});

test("a move keeps every shell exactly once", () => {
  const l = sync(emptyLayout(), ids("a", "b"));
  expect(where(move(l, "b", l.focus, "right"))).toEqual(["a:a", "b:b*"]);
});
