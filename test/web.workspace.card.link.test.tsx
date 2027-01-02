// A link to a card of the Overview (`?card=`): it opens that card in the chat it names, once, on a fresh page and at every press.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { forgetManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { DOCK_HIDDEN_KEY } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARDS_KEY, DOCK_KEY, DOCK_MIN_AREA, DOCK_OPEN_KEY } from "../src/web/lib/workspace.layout.ts";
import { readLastChat, rememberChat, rememberRoot } from "../src/web/lib/workspace.restore.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, layout, markupOf, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const chatOf = (id: string) => ({
  id, sessionId: `s-${id}`, cwd: "/work/shop", agent: "manager", mode: "chat", pinned: false, status: "waiting", pid: 1,
  name: "Shop chat", transcriptPath: null, conn: null, restarts: [], brainKey: `b-${id}`, createdAt: "2026-12-01T00:00:00.000Z",
});
const BOT = { messages: [], more: false, queued: [], linked: false, bot: null };
const HERE = "#/workspace?root=%2Fwork%2Fshop&chat=c1";

type El = HTMLElement & { attributes: Map<string, string>; marks?: Set<string>; open?: boolean };
type Listener = (e: Event) => void;
const saved = new Map<string, string>();
const onWindow = new Map<string, Set<Listener>>();
const onDocument = new Map<string, Set<Listener>>();
const listenIn = (all: Map<string, Set<Listener>>) => ({
  addEventListener: (type: string, fn: Listener) => void (all.get(type) ?? all.set(type, new Set()).get(type)!).add(fn),
  removeEventListener: (type: string, fn: Listener) => void all.get(type)?.delete(fn),
});
const fire = (all: Map<string, Set<Listener>>, type: string) => flushSync(() => [...(all.get(type) ?? [])].forEach((fn) => fn(Object.assign(new Event(type), { key: "Shift" }))));

let undo: (() => void)[] = [];
let box: HTMLElement;
let root: Root | null = null;
let focused: El | null = null;
let scrolls: { id: string | null; block: unknown }[] = [];
/** The answer to the Messages card's reads; while it is held, that card still loads. */
let held: (() => void)[] | null = null;
/** The chat's Work board. */
let steps: object[] = [];

const all = (n: Node): El[] => [...n.childNodes].flatMap((c) => (c.nodeType === 1 ? [c as El, ...all(c)] : []));
const byId = (id: string) => (root ? all(box).find((el) => el.getAttribute("id") === id) ?? null : null);

/** The address moves, as at a press on a link. */
function go(hash: string) {
  if (location.hash === hash) return;
  location.hash = hash;
  fire(onWindow, "hashchange");
}

function answer(url: string): Response | Promise<Response> {
  const path = url.split("?")[0]!;
  const chat = /^\/api\/managers\/(c\d)$/.exec(path);
  if (chat) return Response.json({ manager: chatOf(chat[1]!), approvals: [], events: [{ type: "user", uuid: "u1", text: "Please ship the shop", at: "2026-12-01T00:00:00.000Z" }], health: [], workers: [] });
  if (path === "/api/managers/c1/board" && steps.length) return Response.json({ managerId: "c1", at: "2026-12-14T10:00:00Z", now: [], steps, debt: [], card: null });
  if (path === "/api/managers") return Response.json({ managers: [chatOf("c1"), chatOf("c2")] });
  if (path === "/api/workspace/roots") return Response.json({ roots: [{ id: "/work/shop", name: "shop" }] });
  if (path === "/api/session") return Response.json({ token: "test-only", write: true });
  if (path === "/api/messages") {
    const res = () => Response.json({ state: "ok", at: Date.now(), here: true, mac: "mini", apps: [] });
    return held ? new Promise((done) => held!.push(() => done(res()))) : res();
  }
  if (path === "/api/telegram/history") return Response.json(BOT);
  return Response.json({ error: `no fixture for ${path}` }, { status: 404 });
}

beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  undo = [installTinyDom(), stubDialog()];
  const put = (o: object, n: string, d: PropertyDescriptor) => {
    const was = Object.getOwnPropertyDescriptor(o, n);
    Object.defineProperty(o, n, { configurable: true, ...d });
    undo.push(() => { if (was) Object.defineProperty(o, n, was); else Reflect.deleteProperty(o, n); });
  };
  const set = (o: object, n: string, value: unknown) => put(o, n, { value, writable: true });
  const proto = Object.getPrototypeOf(tinyBox()) as object;
  put(proto, "children", { get(this: El) { return [...this.childNodes].filter((n) => n.nodeType === 1); } });
  put(proto, "classList", { get(this: El) { const marks = (this.marks ??= new Set()); return { add: (...c: string[]) => c.forEach((x) => marks.add(x)), remove: (...c: string[]) => c.forEach((x) => marks.delete(x)), toggle() {}, contains: (c: string) => marks.has(c) }; } });
  set(proto, "getClientRects", () => []);
  set(proto, "isConnected", true);
  set(proto, "hidePopover", () => {});
  set(proto, "focus", function (this: El) { focused = this; });
  set(proto, "scrollIntoView", function (this: El, how?: ScrollIntoViewOptions) { scrolls.push({ id: this.getAttribute("id"), block: how?.block }); });
  set(proto, "querySelector", function (this: El, what: string) { return what === "summary" ? all(this).find((el) => el.nodeName === "SUMMARY") ?? null : null; });
  set(document, "getElementById", byId);
  for (const [name, fn] of Object.entries(listenIn(onDocument))) set(document, name, fn);
  for (const [name, fn] of Object.entries(listenIn(onWindow))) { set(window, name, fn); set(globalThis, name, fn); }
  const dispatch = (e: Event) => { for (const fn of [...(onWindow.get(e.type) ?? [])]) fn(e); return true; };
  set(window, "dispatchEvent", dispatch);
  set(globalThis, "dispatchEvent", dispatch);
  set(globalThis, "HTMLDetailsElement", class { static [Symbol.hasInstance](x: Node) { return x.nodeName === "DETAILS"; } });
  set(globalThis, "MutationObserver", window.ResizeObserver);
  set(globalThis, "history", { state: null, replaceState: (_: unknown, __: string, to: string) => { location.hash = to; } });
  set(window.location, "hostname", "localhost");
  set(window.location, "hash", "");
  set(window.location, "replace", (to: string) => void setTimeout(() => go(to), 0));
  set(globalThis, "localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 });
  set(globalThis, "WebSocket", class { readyState = 0; send() {} close() {} addEventListener() {} removeEventListener() {} });
  set(globalThis, "fetch", async (input: unknown) => answer(String(input)));
  const width = layout.clientWidth;
  undo.push(() => { layout.clientWidth = width; });
});
let warned: ReturnType<typeof spyOn>;
beforeEach(() => {
  layout.clientWidth = () => 1200;
  warned = spyOn(console, "warn").mockImplementation(() => {}); // most reads of the page have no fixture
});
afterEach(async () => {
  leave();
  held?.forEach((done) => done());
  held = null;
  steps = [];
  await Bun.sleep(20);
  warned.mockRestore();
  resetStore();
  forgetManagers();
  saved.clear();
  focused = null;
  scrolls = [];
});
afterAll(async () => {
  closeManagersSocket();
  resetSession();
  await Bun.sleep(2_100); // the last ring goes off on this page, not in the next file's
  for (const fn of undo.reverse()) fn();
});

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => { const on = () => setHash(location.hash); addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  return <WorkspacePage params={parseHash(hash).params} />;
}
function load(hash: string) {
  location.hash = hash;
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<App />));
}
function leave() { flushSync(() => root?.unmount()); root = null; }
/** Waits until it is so; the assertion after it says what is missing. */
async function until(done: () => unknown) {
  for (const end = Date.now() + 3_000; !done() && Date.now() < end; ) await Bun.sleep(5);
  await Bun.sleep(40); // and what would still come after it
}
const card = (id = "telegram") => byId(`dock-${id}`);
const isOpen = (id?: string) => card(id)?.hasAttribute("open") ?? false;
const inFocus = (id?: string) => !!focused && focused.nodeName === "SUMMARY" && focused.parentNode === card(id);
const brought = (id = "telegram") => scrolls.filter((s) => s.id === `dock-${id}` && s.block === "start").length;
const close = (id: string) => {
  const props = Object.entries(card(id)!).find(([k]) => k.startsWith("__reactProps$"))![1] as { onToggle: (e: object) => void };
  flushSync(() => props.onToggle({ currentTarget: { open: false } }));
};
const panels = () => all(box).filter((el) => el.nodeName === "DIALOG" && el.open);

test("the page asks for the panel's code as it starts where the panel stands beside the chat, not where it is a drawer, and a failure only warns", () => {
  const preload = spyOn(LazyDockCards, "preload").mockImplementation(() => Promise.reject(new Error("load page DockCards: chunk is gone")));
  try {
    layout.clientWidth = () => DOCK_MIN_AREA - 1;
    load(HERE);
    expect(preload).not.toHaveBeenCalled();
    leave();
    layout.clientWidth = () => DOCK_MIN_AREA;
    load(HERE);
    expect(byId("chat-dock")).toBeNull(); // the chat is not read yet
    expect(preload).toHaveBeenCalledTimes(1);
  } finally { preload.mockRestore(); }
  return Bun.sleep(0).then(() => expect(warned.mock.calls.flat()).toContain("load page DockCards: chunk is gone"));
});

test("a panel he closed on a wide window draws no column", async () => {
  saved.set(DOCK_KEY, "closed");
  load(HERE);
  await until(() => box.textContent!.includes("Please ship the shop"));
  expect(box.textContent).toContain("Please ship the shop");
  expect(byId("chat-dock")).toBeNull();
});

test("a fresh page opens the closed card at the top, with the focus and a ring, and the address keeps the rest", async () => {
  load(`${HERE}&card=telegram&filter=x`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(saved.get(DOCK_OPEN_KEY)).toBe("telegram");
  expect(inFocus()).toBe(true);
  expect(brought()).toBeGreaterThan(0);
  expect([...card()!.marks!]).toContain("ring-2");
  expect(location.hash).toBe(`${HERE}&filter=x`);
  await Bun.sleep(2_000);
  expect([...card()!.marks!]).not.toContain("ring-2");
});

test("without a link the card stays closed: a reload after one does nothing", async () => {
  load(HERE);
  await until(() => card());
  expect(card()).not.toBeNull();
  expect(isOpen()).toBe(false);
  expect(brought()).toBe(0);
});

test("the same link opens it again after he closed it, and also over the Work board", async () => {
  load(HERE);
  await until(() => card());
  go(`${HERE}&card=telegram`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  close("telegram");
  expect(isOpen()).toBe(false);
  focused = null;
  go(`${HERE}&card=telegram`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  go(`${HERE}&board=1`);
  await until(() => !card());
  expect(card()).toBeNull();
  go(`${HERE}&board=1&card=telegram`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(location.hash).toBe(`${HERE}&board=1`);
});

test("a hidden card is shown again and open", async () => {
  saved.set(DOCK_HIDDEN_KEY, "telegram");
  load(`${HERE}&card=telegram`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(saved.get(DOCK_HIDDEN_KEY) ?? "").toBe("");
});

test("a collapsed block is opened, also when it becomes one only after it has loaded", async () => {
  steps = [{ id: "T-1", text: "Pay", state: "doing" }];
  saved.set(DOCK_CARDS_KEY, "work");
  load(HERE);
  await until(() => card("work")?.textContent?.includes("Pay"));
  expect(isOpen("work")).toBe(false);
  go(`${HERE}&card=work`);
  await until(() => inFocus("work"));
  expect(isOpen("work")).toBe(true);
  expect([saved.get(DOCK_CARDS_KEY), saved.get(DOCK_OPEN_KEY) ?? ""]).toEqual(["", ""]); // pressed as the block it is, not as a tile
  leave();
  saved.set(DOCK_CARDS_KEY, "work");
  load(`${HERE}&card=work`);
  await until(() => inFocus("work") && card("work")!.textContent!.includes("Pay"));
  expect(isOpen("work")).toBe(true);
  expect(inFocus("work")).toBe(true);
});

test("a closed Overview opens, and stays so", async () => {
  saved.set(DOCK_KEY, "closed");
  load(`${HERE}&card=telegram`);
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(saved.get(DOCK_KEY)).toBe("open");
});

test("beside a narrow chat the drawer opens with the card open in it", async () => {
  layout.clientWidth = () => DOCK_MIN_AREA - 1;
  load(`${HERE}&card=telegram`);
  await until(() => inFocus());
  expect(panels().some((d) => d.contains(card()))).toBe(true);
  expect(isOpen()).toBe(true);
  expect(inFocus()).toBe(true);
});

for (const [name, link] of [["bare", "#/workspace?card=telegram"], ["project", "#/workspace?root=%2Fwork%2Fshop&card=telegram"]] as const) {
  test(`a ${name} link lands on the last chat, and the card opens there`, async () => {
    rememberRoot("/work/shop");
    rememberChat("/work/shop", "c1");
    load(link);
    await until(() => inFocus());
    expect(isOpen()).toBe(true);
    expect(location.hash).toBe(HERE);
    expect(readLastChat("/work/shop")).toBe("c1");
  });
}

test("a bare link pressed inside an open chat, and a link to another chat, open the card where they lead", async () => {
  load(HERE);
  await until(() => card());
  go("#/workspace?card=telegram");
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(location.hash).toBe(HERE);
  close("telegram");
  focused = null;
  go("#/workspace?root=%2Fwork%2Fshop&chat=c2&card=telegram");
  await until(() => inFocus());
  expect(isOpen()).toBe(true);
  expect(location.hash).toBe("#/workspace?root=%2Fwork%2Fshop&chat=c2");
});

for (const id of ["nonsense", "video"]) {
  test(`card=${id}: the Overview opens and nothing else`, async () => {
    saved.set(DOCK_KEY, "closed");
    load(`${HERE}&card=${id}`);
    await until(() => card());
    expect(card()).not.toBeNull();
    expect(markupOf(box)).toContain('id="chat-dock"');
    expect(scrolls.filter((s) => s.block === "start")).toEqual([]);
    expect(saved.get(DOCK_OPEN_KEY) ?? "").toBe("");
    expect(location.hash).toBe(HERE);
  });
}

test("when the card's first load ends it is scrolled to once more; not when he did something himself", async () => {
  for (const his of [null, "wheel", "keydown"]) {
    held = [];
    load(`${HERE}&card=telegram`);
    await until(() => inFocus());
    expect(isOpen()).toBe(true);
    expect(brought()).toBe(1);
    if (his) fire(onDocument, his);
    const wait = held;
    held = null;
    wait.forEach((done) => done());
    await until(() => his || brought() > 1);
    expect(brought()).toBe(his ? 1 : 2);
    leave();
    await Bun.sleep(20);
    resetStore();
    saved.clear();
    focused = null;
    scrolls = [];
  }
});
