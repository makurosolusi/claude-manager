// The Terminal card beside the Terminal panel on the page's one connection: the cases of docs/plans/terminal-review-fixes-t2598.md.
// The real card, panel, shared socket and xterm; only the wire is a fake that answers as the host does and records what it is sent.
import { afterAll, afterEach, beforeAll, describe, expect, mock, setSystemTime, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import { ShellTab } from "../src/web/components/workspace.shell.tsx";
import { readShells, TerminalWidget } from "../src/web/components/workspace.dock.terminal.tsx";
import { XTERM_URL } from "../src/server/xterm.asset.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { DRAW_MS, HOLD_MS, KEEP_MS } from "../src/web/lib/terminal.tail.ts";
import { onTerminalShow } from "../src/web/lib/terminal.goto.ts";
import { TERMINAL_CHANNEL, terminalLock } from "../src/web/lib/terminal.window.ts";
import { fakeLocks } from "./web.locks.helpers.ts";
import { closeManagersSocket, useManagersSocket } from "../src/web/lib/use.managers.ts";
import { useDockRead } from "../src/web/lib/workspace.dock.read.ts";
import { useShells, type ShellInfo } from "../src/web/lib/workspace.shells.ts";
import { installTinyDom, layout as dom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

type Frame = { type: string; id?: string; root?: string };
const b64 = (s: string) => Buffer.from(s).toString("base64");
const shell = (id: string, over: Partial<ShellInfo> = {}): ShellInfo => ({ id, root: "p1", title: id, command: null, startedAt: "2026-12-11T00:00:00Z", state: "running", ports: [], lastOutputAt: null, ...over });

/** The host: one project per root, a picture per shell, and what a socket is subscribed to. */
const host = { items: [] as ShellInfo[], text: new Map<string, string>(), subs: new Set<string>(), sent: [] as Frame[], wires: [] as Wire[] };
class Wire {
  readyState = 1;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor() { host.wires.push(this); setTimeout(() => this.onopen?.({}), 0); }
  send(raw: string) {
    const f = JSON.parse(raw) as Frame;
    if (f.type === "hello") return this.recv({ type: "ready" });
    if (!/^(sh|fs|fun)/.test(f.type)) return;
    host.sent.push(f);
    if (f.type === "shunsub") host.subs.delete(f.id!);
    if (f.type !== "shsub") return;
    host.subs.add(f.id!);
    this.recv({ type: "sh.size", id: f.id, cols: 80, rows: 24, holder: null });
    this.recv({ type: "sh.snapshot", id: f.id, cols: 80, rows: 24, data: b64(host.text.get(f.id!) ?? "") });
  }
  close() { this.readyState = 3; }
  recv(f: object) { setTimeout(() => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(f) }); }, 0); }
}
const wire = () => host.wires.at(-1)!;
/** A shell prints: every subscriber hears it, and the list knows when. */
const print = (id: string, line: string, at = Date.now()) => {
  host.text.set(id, `${host.text.get(id) ?? ""}${line}\r\n`);
  host.items = host.items.map((i) => (i.id === id ? { ...i, lastOutputAt: at } : i));
  if (host.subs.has(id)) wire().recv({ type: "sh.data", id, data: b64(`${line}\r\n`) });
};
/** The shell frames sent since the last call. */
const frames = () => host.sent.splice(0).filter((f) => f.type.startsWith("sh")).map((f) => `${f.type} ${f.id}`);

const made: Watched[] = [];
class Watched extends Terminal {
  opened = false; gone = false; snapshots = 0; sizes = 0; focused = 0;
  override focus() { this.focused++; }
  constructor(o?: ConstructorParameters<typeof Terminal>[0]) { super(o); made.push(this); }
  override open() { this.opened = true; }
  override write(d: string | Uint8Array, done?: () => void) { if (d === "\x1bc") this.snapshots++; super.write(d, done); }
  override resize(c: number, r: number) { if (c !== this.cols || r !== this.rows) this.sizes++; super.resize(c, r); }
  override dispose() { this.gone = true; super.dispose(); }
}
const own = () => made.filter((t) => !t.opened && !t.gone);

const eyes = new Set<{ tell: (e: object) => void }>();
const look = (at: "seen" | "away" | "closed") => act(async () => eyes.forEach((o) => o.tell({ isIntersecting: at === "seen", boundingClientRect: { width: at === "closed" ? 0 : 300 } })));
const keeps: { fn: () => void; dead: boolean }[] = [];
/** The 30 s out of sight are over. */
const outlast = () => act(async () => { keeps.splice(0).forEach((k) => { if (!k.dead) k.fn(); }); });
const wait = (ms = DRAW_MS + 60) => act(async () => { await Bun.sleep(ms); });

function Card({ root }: { root: string }) { return <TerminalWidget root={root} list={useDockRead(() => readShells(root), { on: true, ms: 0, name: "card:terminal", key: root })} />; }
/** The panel, with "show me this terminal" handed on as the page and the panel do. */
function Panel({ root }: { root: string }) {
  const socket = useManagersSocket();
  const shells = useShells(socket, root, true, true);
  const [want, setWant] = useState<string | null>(null);
  useEffect(() => onTerminalShow(setWant), []);
  useEffect(() => { if (want) { shells.select(want); setWant(null); } }, [want]);
  return <ShellTab socket={socket} shells={shells} />;
}
function Keep() { useManagersSocket(); return null; }

let page: Root | null = null;
let box: HTMLElement;
let views = { card: false, big: false, panel: false, root: "p1" };
const show = async (over: Partial<typeof views>) => {
  views = { ...views, ...over };
  const { card, big, panel, root } = views;
  await act(async () => page!.render(<><Keep />{panel && <Panel key={`p${root}`} root={root} />}{card && <section><Card root={root} /></section>}{big && <aside><Card root={root} /></aside>}</>));
  await look("seen");
  await wait();
};
const partText = (tag: string) => { const find = (n: any): any => n.nodeName === tag ? n : n.childNodes.map(find).find(Boolean); return (find(box)?.textContent ?? "") as string; };
const cardText = () => partText("SECTION");

const undo: (() => void)[] = [];
const locks = fakeLocks();
/** The shells whose windows this tab opened, as it keeps them. */
let openedHere = '["a"]';

beforeAll(() => {
  undo.push(installTinyDom(), stubDialog());
  const g = globalThis as unknown as Record<string, unknown>;
  const put = (name: string, value: unknown) => { const old = Object.getOwnPropertyDescriptor(g, name); Object.defineProperty(g, name, { value, configurable: true, writable: true }); undo.push(() => { if (old) Object.defineProperty(g, name, old); else delete g[name]; }); };
  const store = new Map<string, string>();
  put("navigator", { platform: navigator.platform, userAgent: navigator.userAgent, locks: locks.locks });
  put("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() });
  put("sessionStorage", { getItem: () => openedHere, setItem() {} });
  put("IS_REACT_ACT_ENVIRONMENT", true);
  put("MutationObserver", class { observe() {} disconnect() {} });
  put("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  const width = dom.clientWidth;
  const create = document.createElement;
  dom.clientWidth = () => 800;
  document.createElement = ((name: string) => Object.assign(create(name), { clientHeight: 600, offsetHeight: 36, getContext: () => null, remove() {} })) as never;
  undo.push(() => { dom.clientWidth = width; document.createElement = create; });
  put("WebSocket", Wire);
  put("IntersectionObserver", class { constructor(readonly cb: (e: object[]) => void) {} tell(e: object) { this.cb([e]); } observe() { eyes.add(this); } disconnect() { eyes.delete(this); } });
  const { setTimeout: later, clearTimeout: stop } = globalThis;
  put("setTimeout", (fn: () => void, ms?: number) => { if (ms !== KEEP_MS) return later(fn, ms); const k = { fn, dead: false }; keeps.push(k); return k; });
  put("clearTimeout", (h: any) => { if (keeps.includes(h)) h.dead = true; else stop(h); });
  put("fetch", async (url: string) => (url === "/api/session" ? Response.json({ token: "t", readOnly: false }) : Response.json({ items: host.items.filter((i) => url.includes(`root=${i.root}`)) })));
});
/** A clean page with these shells; each has printed its name. */
async function start(...items: ShellInfo[]) {
  closeManagersSocket();
  resetSession();
  resetStore();
  localStorage.clear();
  mock.module(XTERM_URL, () => ({ Terminal: Watched, then: undefined }));
  Object.assign(host, { items, text: new Map(items.map((i) => [i.id, `hello from ${i.id}\r\n`])), subs: new Set(), sent: [], wires: [] });
  made.length = keeps.length = 0;
  views = { card: false, big: false, panel: false, root: "p1" };
  box = tinyBox();
  page = createRoot(box);
  await show({});
}
afterEach(async () => { await act(async () => page?.unmount()); page = null; await wait(20); setSystemTime(); });
afterAll(() => { closeManagersSocket(); resetSession(); resetStore(); undo.reverse().forEach((f) => f()); });

const three = () => [shell("a", { lastOutputAt: 100 }), shell("b", { lastOutputAt: 50 }), shell("c")];

describe("the card alone", () => {
  test("1: of 12 shells only the one that printed last is watched, with one snapshot", async () => {
    await start(...Array.from({ length: 12 }, (_, i) => shell(`s${i}`, { lastOutputAt: i === 7 ? 900 : i })));
    await show({ card: true });
    expect([frames(), made.length, made[0]!.snapshots]).toEqual([["shsub s7"], 1, 1]);
    expect(cardText()).toContain("hello from s7");
  });

  test("holds the last 60 lines; those older than the 8 show only in a card of a set height", async () => {
    await start(shell("a"));
    host.text.set("a", Array.from({ length: 70 }, (_, i) => `row ${i}\r\n`).join(""));
    await show({ card: true });
    const rows = (n: any): any[] => [...(/^row \d+$/.test(n.getAttribute?.("title") ?? "") ? [n] : []), ...n.childNodes.flatMap(rows)];
    const all = rows(box);
    expect([all.length, all[0].textContent, all.at(-1).textContent]).toEqual([60, "row 10", "row 69"]);
    expect(all.map((n) => n.getAttribute("class").split(" ").includes("hidden"))).toEqual(all.map((_, i) => i < 52));
  });

  test("7: 10 s out of sight costs nothing and the lines are right at once; after 40 s given back, one snapshot on return; closed: at once", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    await look("away");
    await wait();
    print("a", "while away");
    await wait();
    expect(cardText()).not.toContain("while away"); // nothing is drawn out of sight
    await look("seen");
    expect([cardText().includes("while away"), frames()]).toEqual([true, []]);
    await look("away");
    await outlast();
    expect([frames(), own().length]).toEqual([["shunsub a"], 0]);
    await look("seen");
    await wait();
    expect([frames(), own().length, own()[0]!.snapshots]).toEqual([["shsub a"], 1, 1]);
    await look("closed");
    expect(frames()).toEqual(["shunsub a"]);
  });

  test("8: another shell prints: after the hold the card moves to it, one shunsub and one shsub, never empty between", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    print("b", "b is busy", 5_000);
    await wait();
    expect(frames()).toEqual([]);
    setSystemTime(new Date(Date.now() + HOLD_MS + 1_000)); // past the hold; the list is read again too
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) { await wait(20); seen.push(cardText()); }
    expect(frames()).toEqual(["shunsub a", "shsub b"]);
    expect(seen.at(-1)).toContain("b is busy");
    expect(seen.filter((s) => !s.includes("hello from"))).toEqual([]);
  });

  test("8: output on the shared connection counts at once, however wrong this device's clock is", async () => {
    await start(shell("a", { lastOutputAt: Date.now() + 9e9 }), shell("b"));
    await show({ card: true });
    setSystemTime(new Date(Date.now() + HOLD_MS + 1_000));
    await wait();
    frames();
    wire().recv({ type: "sh.data", id: "b", data: b64("x") });
    await wait();
    expect(frames()).toEqual(["shunsub a", "shsub b"]);
  });

  test("9: the connection is lost and comes back: one shsub, the lines right again, the notice gone", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    wire().readyState = 3;
    await act(async () => wire().onclose!({ code: 1006 }));
    await wait();
    expect(cardText()).toContain("This may be old");
    expect(cardText()).toContain("hello from a"); // the old lines stay
    host.subs.clear();
    print("a", "missed line");
    await act(async () => press(box, "Try again"));
    await wait();
    await wait();
    expect(frames()).toEqual(["shsub a"]);
    expect(cardText()).toContain("missed line");
    expect(cardText()).not.toContain("This may be old");
    expect(host.wires.length).toBe(2);
  });

  test("10: the shown shell is closed: the next one by the rule, the old xterm is gone", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    host.items = host.items.slice(1);
    await act(async () => { wire().recv({ type: "sh.list", root: "p1", items: host.items }); });
    await wait();
    await wait();
    expect([frames(), made[0]!.gone, own().length]).toEqual([["shunsub a", "shsub b"], true, 1]);
    expect(cardText()).toContain("hello from b");
  });

  test("xterm did not load: the card says so, and Try again loads it", async () => {
    await start(...three());
    // import() of a module with a `then` settles as that says: a download that failed, remembered by its address
    mock.module(XTERM_URL, () => ({ Terminal: Watched, then: (_: unknown, no: (e: Error) => void) => no(new Error("offline")) }));
    await show({ card: true });
    expect(cardText()).toContain("Couldn't load terminals");
    expect(cardText()).not.toContain("Loading");
    mock.module(`${XTERM_URL}&again=1`, () => ({ Terminal: Watched }));
    await act(async () => press(box, "Try again"));
    await wait();
    expect(cardText()).toContain("hello from a");
    expect(host.subs).toEqual(new Set(["a"]));
  });
});

describe("the card beside the panel", () => {
  /** What the panel's terminals went through so far. */
  const panelTerms = () => made.filter((t) => t.opened).map((t) => [t.gone, t.snapshots, t.sizes]);

  test("2, 5, 12: the card opens and closes beside a full-screen program: no frame at all, no terminal is drawn anew or resized", async () => {
    await start(...three());
    host.text.set("a", "\x1b[?1049h\x1b[Hvim here");
    await show({ panel: true });
    expect(new Set(frames().filter((f) => f.startsWith("shsub")))).toEqual(new Set(["shsub a", "shsub b", "shsub c"]));
    const before = panelTerms();
    await show({ card: true });
    expect(cardText()).toContain("vim here");
    expect([frames(), panelTerms(), own().length]).toEqual([[], before, 0]);
    await show({ card: false });
    print("a", "goes on");
    await wait();
    expect([frames(), panelTerms(), host.subs.size]).toEqual([[], before, 3]);
    expect(made.find((t) => t.opened)!.buffer.active.getLine(0)!.translateToString(true)).toContain("goes on");
  });

  test("3, 4: the panel opens after the card and closes again: lines all the time, then only the shown shell is watched", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    const seen: string[] = [];
    const watch = async () => { for (let i = 0; i < 25; i++) { await wait(20); seen.push(cardText()); } };
    await show({ panel: true });
    await watch();
    expect(panelTerms().map(([gone]) => gone)).toEqual([false, false, false]);
    expect(made.filter((t) => t.opened).map((t) => t.buffer.active.getLine(0)!.translateToString(true))).toEqual(["hello from a", "hello from b", "hello from c"]);
    expect(own().length).toBe(0); // the panel's is read now
    frames();
    await show({ panel: false });
    await watch();
    expect([[...host.subs], own().length, frames().filter((f) => f === "shsub a").length]).toEqual([["a"], 1, 1]);
    print("a", "still here");
    await wait();
    expect(cardText()).toContain("still here");
    expect(seen.filter((s) => !s.includes("hello from a"))).toEqual([]);
  });

  test("Go to terminal: each press gives the wanted terminal the focus once, also when it was shown already or is still loading", async () => {
    await start(...three());
    await show({ card: true });
    const go = () => act(async () => press(box, "Go to terminal"));
    const focus = () => made.filter((t) => t.opened).map((t) => t.focused);
    let loaded = () => {};
    const slow = new Promise<void>((r) => { loaded = r; });
    mock.module(XTERM_URL, () => ({ Terminal: Watched, then: (ok: (m: object) => void) => void slow.then(() => ok({ Terminal: Watched })) }));
    await show({ panel: true });
    const icon = (n: any): string => [n.getAttribute?.("class") ?? "", ...n.childNodes.map(icon)].join(" ");
    const find = (n: any): any => (n.getAttribute?.("aria-label") === "Go to terminal" ? n : n.childNodes.map(find).find(Boolean));
    expect(icon(find(box))).toContain("lucide-chevron-right");
    await go();
    expect(focus()).toEqual([]);
    loaded();
    await wait();
    expect(focus()).toEqual([1, 0, 0]);
    await go();
    await go();
    expect(focus()).toEqual([3, 0, 0]);
    // Later drawings and a new terminal somewhere else leave the focus where the owner put it.
    host.items = [...host.items, shell("d")];
    await act(async () => wire().recv({ type: "sh.list", root: "p1", items: host.items }));
    await show({});
    expect(focus()).toEqual([3, 0, 0, 0]);
  });

  test("Go to terminal, for one in a window of its own: that window comes to the front, the panel is asked for nothing", async () => {
    await start(...three());
    const heard: unknown[] = [];
    const channel = new BroadcastChannel(TERMINAL_CHANNEL);
    channel.onmessage = (e) => heard.push(e.data);
    let free = () => {};
    void locks.locks.request(terminalLock({ root: "p1", shell: "a" }), {}, () => new Promise<void>((r) => { free = r; }));
    channel.postMessage({ type: "here", root: "p1", shell: "a" });
    const win = { closed: false, fronts: 0, location: { href: "http://x/#/terminal" }, focus() { this.fronts++; }, close() {} };
    (window as unknown as { open: unknown }).open = (url: string, name: string) => (url === "" && name === "cm-term-a" ? win : null);
    const asked: unknown[] = [];
    const off = onTerminalShow((id) => asked.push(id));
    await show({ card: true });
    await act(async () => press(box, "Go to terminal"));
    expect([win.fronts, asked]).toEqual([1, []]);
    await act(async () => { free(); await Bun.sleep(20); });
    await act(async () => press(box, "Go to terminal"));
    expect([win.fronts, asked, heard]).toEqual([1, ["a"], []]);
    off();
    channel.close();
  });

  test("Go to terminal in a tab that did not open the window: the panel is asked, and no window", async () => {
    openedHere = "[]";
    await start(...three());
    const channel = new BroadcastChannel(TERMINAL_CHANNEL);
    let free = () => {};
    void locks.locks.request(terminalLock({ root: "p1", shell: "a" }), {}, () => new Promise<void>((r) => { free = r; }));
    channel.postMessage({ type: "here", root: "p1", shell: "a" });
    const opens: string[] = [];
    (window as unknown as { open: unknown }).open = (url: string) => (opens.push(url), null);
    const asked: unknown[] = [];
    const off = onTerminalShow((id) => asked.push(id));
    await show({ card: true });
    await act(async () => press(box, "Go to terminal"));
    expect([asked, opens]).toEqual([["a"], []]);
    await act(async () => { free(); await Bun.sleep(20); });
    openedHere = '["a"]';
    off();
    channel.close();
  });

  test("6: the enlarged card reads the same stream; closing it stops nothing", async () => {
    await start(...three());
    await show({ card: true });
    frames();
    await show({ big: true });
    expect([partText("ASIDE").includes("hello from a"), frames(), made.length]).toEqual([true, [], 1]);
    await show({ big: false });
    print("a", "after it");
    await wait();
    expect([frames(), cardText().includes("after it")]).toEqual([[], true]);
  });

  test("11: another project: nothing of the old one stays watched", async () => {
    await start(...three(), shell("z", { root: "p2", lastOutputAt: 5 }));
    await show({ card: true, panel: true });
    host.sent.length = 0;
    await show({ root: "p2" });
    await wait();
    expect([...host.subs]).toEqual(["z"]);
    expect(host.sent.filter((f) => f.type === "funsub").map((f) => f.root)).toEqual(["p1"]);
    expect(cardText()).toContain("hello from z");
    await show({ card: false, panel: false });
    expect(host.subs.size).toBe(0);
  });
});
