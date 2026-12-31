import { afterEach, describe, expect, test } from "bun:test";
import { terminalWindowHref } from "../src/web/lib/terminal.window.address.ts";
import { createTerminalWindows } from "../src/web/lib/terminal.window.panel.ts";
import { holdTerminal, terminalLock } from "../src/web/lib/terminal.window.ts";
import { fakeLocks } from "./web.locks.helpers.ts";

const AT = { root: "p1", shell: "s1" };
const OTHER = { root: "p2", shell: "s9" };
const PART = { w: 700.4, h: 500 };
const WAIT = 40;
const settle = (ms = 8) => Bun.sleep(ms);

const channels: BroadcastChannel[] = [];
afterEach(() => { for (const c of channels.splice(0)) c.close(); });
let room = 0;

/** One browser: its locks, its channel, the dashboards in it and the windows they open. */
function browser() {
  const own = fakeLocks();
  const name = `cm-panel-${room++}`;
  const join = () => { const c = new BroadcastChannel(name); channels.push(c); return c; };
  type Win = { url: string; name: string; features?: string; closed: boolean; fronts: number; location: { href: string }; focus(): void; close(): void; held?: ReturnType<typeof holdTerminal> };
  const opened: Win[] = [];
  const state = { blocks: false, deaf: false };
  /** What `window.open` does. `knows`: that page can find a window by its name, as the one that opened it. */
  const openFor = (knows: Win[]) => (url: string, winName: string, features?: string) => {
    if (state.blocks) return null;
    const there = knows.find((w) => w.name === winName && !w.closed);
    if (there && !url) return there;
    const w: Win = { url, name: winName, features, closed: false, fronts: 0, location: { href: url ? `http://x/${url}` : "about:blank" }, focus() { w.fronts++; }, close() { w.closed = true; } };
    opened.push(w);
    knows.push(w);
    return w;
  };
  /** One tab's sessionStorage, which a reload keeps. */
  const tabStore = () => { const all = new Map<string, string>(); return { getItem: (k: string) => all.get(k) ?? null, setItem: (k: string, v: string) => void all.set(k, v) }; };
  const dashboard = ({ secure = true, knows = [] as Win[], tab = tabStore() as Pick<Storage, "getItem" | "setItem"> } = {}) => {
    const returned: string[] = [];
    const w = createTerminalWindows({ locks: secure ? own.locks : undefined, channel: join(), open: openFor(knows), screen: () => ({ w: 1000, h: 800 }), returned: (s) => void returned.push(s), openMs: WAIT, letGoMs: WAIT, session: () => tab });
    w.look(AT.root);
    return { ...w, returned, knows, tab, has: (a = AT) => w.away().has(terminalLock(a)) };
  };
  /** The page in the window: it takes the terminal. */
  const load = (win: Pick<Win, "close"> & { held?: Win["held"] }, address = AT) => {
    const channel = join();
    win.held = holdTerminal(address, { locks: own.locks, channel: state.deaf ? { postMessage: (m) => channel.postMessage(m), addEventListener: () => {} } : channel, close: () => win.close(), letGoMs: WAIT });
    return win.held;
  };
  return { ...own, state, opened, dashboard, load, take: (address = AT) => load({ close() {} }, address) };
}

describe("moving a terminal to a window", () => {
  test("it opens at once, as large as its part, and the terminal is away only once the window has it", async () => {
    const b = browser();
    const d = b.dashboard();
    expect(d.open(AT, PART)).toBe("opened");
    expect(b.opened.map((w) => [w.url, w.name, w.features])).toEqual([[terminalWindowHref(AT), "cm-term-s1", "popup,width=700,height=500"]]);
    await settle();
    expect(d.has()).toBe(false);
    b.load(b.opened[0]!);
    await settle();
    expect([d.has(), d.has({ root: "p1", shell: "s2" }), d.has(OTHER)]).toEqual([true, false, false]);
  });
  test("never smaller than 640x400 nor larger than the screen", () => {
    const b = browser();
    const d = b.dashboard();
    d.open(AT, { w: 100, h: 0 });
    d.open(OTHER, { w: 5000, h: 5000 });
    expect(b.opened.map((w) => w.features)).toEqual(["popup,width=640,height=400", "popup,width=1000,height=800"]);
  });
  test("pressed twice, before or after it is there: one window, brought to the front", async () => {
    const b = browser();
    const d = b.dashboard();
    d.open(AT, PART);
    d.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    d.open(AT, PART);
    expect([b.opened.length, b.opened[0]!.fronts]).toEqual([1, 2]);
  });
  test("blocked: said so, nothing moves, and the next press tries again", async () => {
    const b = browser();
    const d = b.dashboard();
    b.state.blocks = true;
    expect(d.open(AT, PART)).toBe("blocked");
    await settle();
    expect([d.has(), b.opened.length]).toEqual([false, 0]);
    b.state.blocks = false;
    expect(d.open(AT, PART)).toBe("opened");
  });
  test("a window that never has it, or was closed before: the terminal stays, and a press opens again", async () => {
    const b = browser();
    const d = b.dashboard();
    d.open(AT, PART);
    await settle(WAIT + 10);
    expect(d.has()).toBe(false);
    d.open(AT, PART);
    b.opened[1]!.close();
    d.open(AT, PART);
    expect(b.opened.length).toBe(3);
  });
  test("without Web Locks nothing can be moved, and nothing is asked", async () => {
    const d = browser().dashboard({ secure: false });
    await d.ready;
    expect([d.works, d.show(AT), d.has()]).toEqual([false, false, false]);
  });
});

describe("back in the panel", () => {
  test("the window is closed or crashes: back at once, and no focus", async () => {
    const b = browser();
    let free = () => {};
    void b.locks.request(terminalLock(AT), {}, () => new Promise<void>((r) => { free = r; }));
    const d = b.dashboard();
    await d.ready;
    expect(d.has()).toBe(true);
    free();
    await settle();
    expect([d.has(), d.returned]).toEqual([false, []]);
  });
  test("asked for here or in the window: back with the focus, once, and the window closes", async () => {
    for (const from of ["panel", "window"]) {
      const b = browser();
      const d = b.dashboard();
      d.open(AT, PART);
      const held = b.load(b.opened[0]!);
      await settle();
      if (from === "panel") { d.bringBack(AT); d.bringBack(AT); } else held.bringBack();
      await settle();
      expect([from, d.has(), d.returned, b.opened[0]!.closed, b.held()]).toEqual([from, false, ["s1"], true, false]);
    }
  });
  test("a project that is not on this page gets no focus", async () => {
    const b = browser();
    const d = b.dashboard();
    const held = b.take(OTHER);
    await settle();
    held.bringBack();
    await settle();
    expect([d.has(OTHER), d.returned]).toEqual([false, []]);
  });
  test("a window that hangs loses it after the wait", async () => {
    const b = browser();
    const d = b.dashboard();
    b.state.deaf = true;
    d.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    d.bringBack(AT);
    await settle();
    expect(d.has()).toBe(true);
    await settle(WAIT + 10);
    expect([d.has(), d.returned, b.opened[0]!.closed]).toEqual([false, ["s1"], true]);
  });
  test("moved on to another window: it never shows here meanwhile, and nothing gets the focus", async () => {
    const b = browser();
    const d = b.dashboard();
    b.take();
    await settle();
    const second = b.take();
    await settle();
    let shown = 0;
    d.on(() => { if (!d.has()) shown++; });
    await second.useHere();
    await settle(20);
    expect([second.place(), d.has(), shown, d.returned]).toEqual(["mine", true, 0, []]);
    second.bringBack();
    await settle();
    expect([d.has(), d.returned]).toEqual([false, ["s1"]]);
  });
});

describe("to the front", () => {
  test("not away: false, and no window is opened", () => {
    const b = browser();
    expect([b.dashboard().show(AT), b.opened.length]).toEqual([false, 0]);
  });
  test("after a reload the dashboard knows it is away, and finds the window by its name", async () => {
    const b = browser();
    const before = b.dashboard();
    before.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    const d = b.dashboard({ knows: before.knows, tab: before.tab });
    await d.ready;
    expect(d.has()).toBe(true);
    expect([d.show(AT), b.opened.length, b.opened[0]!.fronts]).toEqual([true, 1, 1]);
  });
  test("only the tab that opened it can show it: another one is told no, and nothing opens or moves", async () => {
    const b = browser();
    const first = b.dashboard();
    first.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    const d = b.dashboard();
    await d.ready;
    expect([first.openedHere(AT), d.openedHere(AT), d.has()]).toEqual([true, false, true]);
    expect([d.show(AT), b.opened.length, b.opened[0]!.fronts, first.show(AT), b.opened[0]!.fronts]).toEqual([false, 1, 0, true, 1]);
  });
  test("the key in a tab that did not open it brings the terminal back, never a second window", async () => {
    const b = browser();
    const first = b.dashboard();
    first.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    const d = b.dashboard();
    await d.ready;
    expect(d.open(AT, PART)).toBe("opened");
    await settle();
    expect([b.opened.length, d.has(), d.returned]).toEqual([1, false, ["s1"]]);
  });
  test("dragged out in a tab that did not open it: nothing is asked and the window stays; the tab that did brings it to the front", async () => {
    const b = browser();
    const first = b.dashboard();
    first.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    const d = b.dashboard();
    await d.ready;
    const said: unknown[] = [];
    const ear = new BroadcastChannel(`cm-panel-${room - 1}`);
    ear.addEventListener("message", (e) => said.push(e.data));
    channels.push(ear);
    d.open(AT, PART, { x: 5, y: 5 });
    await settle(WAIT * 2);
    expect([said, b.opened.length, b.opened[0]!.closed, b.opened[0]!.fronts, d.has(), d.returned]).toEqual([[], 1, false, 0, true, []]);
    first.open(AT, PART, { x: 5, y: 5 });
    expect([b.opened.length, b.opened[0]!.fronts]).toEqual([1, 1]);
  });
  test("its window is not there any more: false, no blank window stays, and the offer to show it goes", async () => {
    const b = browser();
    const before = b.dashboard();
    before.open(AT, PART);
    b.load(b.opened[0]!);
    await settle();
    b.opened[0]!.close(); // closed by hand, the lock not yet free
    let drawn = 0;
    before.on(() => drawn++);
    expect([before.show(AT), b.opened.map((w) => w.closed), before.openedHere(AT), drawn]).toEqual([false, [true, true], false, 1]);
  });
  test("a tab whose storage throws counts as not having opened it, without an error", async () => {
    const b = browser();
    const tab = { getItem: (): string => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    const d = b.dashboard({ tab });
    expect(d.open(AT, PART)).toBe("opened");
    b.load(b.opened[0]!);
    await settle();
    expect([d.has(), d.openedHere(AT)]).toEqual([true, false]);
  });
  test("the window is gone: the tab forgets that it opened it; one that only reloads is kept", async () => {
    const b = browser();
    const d = b.dashboard();
    d.open(AT, PART);
    const win = b.opened[0]!;
    b.load(win).bringBack(); // lets go, and the window closes
    await settle(WAIT + 20);
    expect(d.openedHere(AT)).toBe(false);
    d.open(AT, PART);
    const reload = b.opened[1]!;
    b.load({ close() {} }).bringBack(); // the lock is free while the window itself stays
    await settle(WAIT + 20);
    expect([reload.closed, d.openedHere(AT)]).toEqual([false, true]);
  });
  test("two away at once, in two projects: each its own", async () => {
    const b = browser();
    const d = b.dashboard();
    d.open(AT, PART);
    d.open(OTHER, PART);
    b.load(b.opened[0]!);
    b.load(b.opened[1]!, OTHER);
    await settle();
    expect([d.has(), d.has(OTHER)]).toEqual([true, true]);
    d.show(OTHER);
    d.bringBack(AT);
    await settle();
    expect([d.has(), d.has(OTHER), b.opened.map((w) => [w.closed, w.fronts])]).toEqual([false, true, [[true, 0], [false, 1]]]);
  });
});
