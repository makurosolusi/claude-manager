// The page of a terminal's own window in the tiny page, with a counted xterm in place of the real one.
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { XTERM_URL } from "../src/server/xterm.asset.ts";
import { TerminalWindowShell } from "../src/web/components/terminal.window.shell.tsx";
import { TerminalWindow } from "../src/web/components/terminal.window.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import type { HeldTerminal, TerminalPlace } from "../src/web/lib/terminal.window.ts";
import type { ShellInfo } from "../src/web/lib/workspace.shells.ts";
import { installTinyDom, layout as dom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

type El = HTMLElement & { childNodes: El[] };
const AT = { root: "proj", shell: "a" };
const shell = (over: Partial<ShellInfo> = {}): ShellInfo => ({ id: "a", root: "proj", title: "api", command: null, startedAt: "2026-12-11T00:00:00Z", state: "running", ports: [], ...over });
const LAYOUT = "stored layout of the panel";

let items: ShellInfo[] = [];
let answer: (() => Response) | null = null;
let terms: { focused: number; gone: boolean; disableStdin?: boolean; type?: (s: string) => void }[] = [];
let sent: { type: string }[] = [];
const typed = () => sent.filter((f) => f.type === "shin").length;
let calls: string[] = [];
let wrote: string[] = [];
let backs = 0;
let root: Root | null = null;
let box: El;
const undo: (() => void)[] = [];
const heard = new Map<string, Set<(f: unknown) => void>>();
const socket = {
  shSend: (f: { type: string }) => (sent.push(f), true),shSubscribe: (id: string) => (calls.push(`+${id}`), true), shUnsubscribe: (id: string) => void calls.push(`-${id}`), shRefresh() {}, retryNow() {},
  fsSubscribe: (r: string) => void calls.push(`watch ${r}`), fsUnsubscribe() {},
  on: (type: string, fn: (f: unknown) => void) => { const all = heard.get(type) ?? new Set(); heard.set(type, all.add(fn)); return () => all.delete(fn); },
} as never;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const tell = async (type: string, f: object) => { await act(async () => heard.get(type)?.forEach((fn) => fn(f))); await settle(); };
const text = () => box.textContent;

async function open(first: ShellInfo[]) {
  items = first;
  box = tinyBox() as El;
  root = createRoot(box);
  await act(async () => root!.render(<TerminalWindowShell socket={socket} address={AT} gone={<p>gone</p>} onBack={() => backs++} />));
  await settle();
}

beforeAll(() => {
  undo.push(installTinyDom(), stubDialog());
  const g = globalThis as Record<string, unknown>;
  const put = (name: string, value: unknown) => { const old = Object.getOwnPropertyDescriptor(g, name); Object.defineProperty(g, name, { value, configurable: true, writable: true }); undo.push(() => { if (old) Object.defineProperty(g, name, old); else delete g[name]; }); };
  put("localStorage", { getItem: () => LAYOUT, setItem: (k: string) => void wrote.push(k), removeItem: (k: string) => void wrote.push(k) });
  put("IS_REACT_ACT_ENVIRONMENT", true);
  put("MutationObserver", class { observe() {} disconnect() {} });
  put("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  put("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  put("fetch", async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "t", readOnly: false });
    if (url === "/api/workspace/roots") return Response.json({ roots: [{ id: "other", name: "Other" }, { id: "proj", name: "Shop" }] });
    return answer ? answer() : Response.json({ items });
  });
  const width = dom.clientWidth;
  dom.clientWidth = () => 800;
  const create = document.createElement;
  document.createElement = ((name: string) => Object.assign(create(name), { getContext: () => null, remove() {} })) as never;
  undo.push(() => { dom.clientWidth = width; document.createElement = create; });
  resetSession();
  mock.module(XTERM_URL, () => ({
    Terminal: class {
      own = { focused: 0, gone: false } as (typeof terms)[number];
      cols = 80; rows = 24; options = this.own; buffer = { active: { type: "normal" } };
      constructor() { terms.push(this.own); }
      focus() { this.own.focused++; }
      dispose() { this.own.gone = true; }
      open() {} attachCustomKeyEventHandler() {} onData(f: (s: string) => void) { this.own.type = f; return { dispose() {} }; } onBinary() { return { dispose() {} }; }
      getSelection() { return ""; } resize() {} reset() {} write() {} selectAll() {} clear() {} paste() {}
    },
  }));
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  [terms, sent, calls, wrote, backs, answer] = [[], [], [], [], 0, null];
  setCurrentLang("en");
});
afterAll(() => { resetSession(); undo.reverse().forEach((f) => f()); });

test("a running terminal: its name, focus at once, the title with the project, and nothing written to the panel's storage", async () => {
  await open([shell({ id: "b", title: "web" }), shell()]);
  expect([text().includes("api"), text().includes("web"), document.title]).toEqual([true, false, "api · Shop"]);
  expect([terms.length, terms[0]!.focused]).toEqual([1, 1]);
  expect(calls).toEqual(["watch proj", "+a"]); // only this one, and the project first
  expect(wrote).toEqual([]);
});

test("it ends: the lines stay and the bar says with which code; then the list loses it and nothing changes", async () => {
  await open([shell()]);
  await tell("sh.exit", { id: "b", code: 1, signal: null });
  expect(text()).not.toContain("Ended");
  await tell("sh.exit", { id: "a", code: 3, signal: null });
  expect(text()).toContain("Ended with code 3");
  await tell("sh.list", { root: "proj", items: [] });
  expect(text()).toContain("Ended with code 3");
  expect([terms.length, terms[0]!.gone, terms[0]!.disableStdin]).toEqual([1, false, true]);
});

test("claude-manager restarted without it: the lines stay, Ended", async () => {
  await open([shell()]);
  items = [];
  await tell("connection", { up: true });
  expect([text().includes("Ended"), text().includes("gone"), terms[0]!.gone]).toEqual([true, false, false]);
});

test("a terminal or a project that is not known: gone, not an endless wait", async () => {
  await open([shell({ id: "b" })]);
  expect([text(), terms.length]).toEqual(["gone", 0]);
  await act(async () => root!.unmount());
  answer = () => Response.json({ error: "unknown project" }, { status: 400 });
  await open([]);
  expect(text()).toBe("gone");
});

test("the list cannot be read: the reason and Try again", async () => {
  answer = () => Response.json({ error: "busy" }, { status: 503 });
  await open([shell()]);
  expect(text()).toContain("Couldn't load terminals. busy");
  answer = null;
  await act(async () => press(box, "Try again"));
  await settle();
  expect([text().includes("api"), terms.length]).toEqual([true, 1]);
});

test("renamed in the panel: the bar and the title follow; another project's list does not", async () => {
  await open([shell()]);
  await tell("sh.list", { root: "other", items: [] });
  await tell("sh.list", { root: "proj", items: [shell({ title: "server" })] });
  expect([text().includes("server"), text().includes("Ended"), document.title, terms.length]).toEqual([true, false, "server · Shop", 1]);
});

test("typing reaches the terminal; an agent's shows its name, and its log takes no typing", async () => {
  await open([shell({ owner: { managerId: "m1", name: "rima" } })]);
  terms[0]!.type!("ls");
  expect([text().includes("Rima"), typed()]).toEqual([true, 1]);
  await act(async () => root!.unmount());
  sent = [];
  await open([shell({ kind: "log", owner: { managerId: "m1", name: "rima" } })]);
  terms[1]!.type!("ls");
  expect([text().includes("Rima"), typed()]).toEqual([true, 0]);
});

test("Back to the dashboard is one button in the bar, with a word, in both languages", async () => {
  const all = (el: El): El[] => el.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...all(c)] : []));
  const word = () => all(box).filter((e) => e.tagName === "BUTTON").map((b) => [b.textContent, all(b).find((e) => e.tagName === "SPAN")?.getAttribute("class")]);
  await open([shell({ title: "a".repeat(60) })]);
  expect(word()).toEqual([["Bring back", "max-[260px]:hidden"]]);
  await act(async () => press(box, "Bring back to the dashboard"));
  expect(backs).toBe(1);
  await act(async () => root!.unmount());
  setCurrentLang("id");
  await open([shell({ state: "exited", exit: { code: 2, signal: null } })]);
  expect(text()).toContain("Berhenti dengan kode 2");
  expect(word()[0]![0]).toBe("Kembalikan");
  await act(async () => press(box, "Kembalikan ke dashboard"));
  expect(backs).toBe(2);
});

test("the bar can be dragged and says which terminal it is, but not while its name is typed", async () => {
  await open([shell()]);
  const all = (el: El): El[] => el.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...all(c)] : []));
  const props = (tag: string) => Object.entries(all(box).find((e) => e.tagName === tag)!).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { draggable: boolean; onDragStart: (e: unknown) => void; onDoubleClick: () => void };
  const data: string[] = [];
  /** `inside`: what the drag starts in is part of the first of these the bar looks for. */
  const drag = (inside: string | null) => props("HEADER").onDragStart({ target: { closest: (of: string) => (inside && of.split(/, ?/).includes(inside) ? {} : null) }, dataTransfer: { setData: (k: string) => data.push(k) } });
  drag(null);
  expect([props("HEADER").draggable, data]).toEqual([true, ["application/x-cm-terminal", "application/x-cm-terminal.a"]]);
  await act(async () => props("H1").onDoubleClick());
  expect(props("HEADER").draggable).toBe(false);
  data.length = 0;
  drag("input"); // selected text of the name box: the browser's own text drag
  expect(data).toEqual([]);
});

test("the window's sentences: no address, another window, back in the dashboard", async () => {
  let used = 0;
  const at = (place: TerminalPlace) => ({ address: AT, held: { place: () => place, on: () => () => {}, bringBack() {}, useHere: async () => void used++ } satisfies HeldTerminal });
  const drawn = async (of: Parameters<typeof TerminalWindow>[0]["of"]) => {
    await act(async () => root?.unmount());
    box = tinyBox() as El;
    root = createRoot(box);
    await act(async () => root!.render(<TerminalWindow of={of} />));
    return text();
  };
  expect(await drawn(null)).toContain("This terminal is gone");
  expect(await drawn(at("asking"))).toBe("");
  expect(await drawn(at("back"))).toBe("The terminal is back in the dashboard");
  expect(await drawn(at("elsewhere"))).toContain("This terminal is already in another window");
  await act(async () => press(box, "Use it here"));
  expect(used).toBe(1);
  setCurrentLang("id");
  expect(await drawn(at("elsewhere"))).toBe("Terminal ini sudah ada di jendela lainPakai di sini");
});
