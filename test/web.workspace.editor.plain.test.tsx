import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PLAIN_MAX_CHARS, PLAIN_MAX_LINES, PlainText, plainLines } from "../src/web/components/workspace.editor.plain.tsx";
import { EditorPane } from "../src/web/components/workspace.editor.tsx";
import * as loader from "../src/web/lib/workspace.monaco.load.ts";
import { installTinyDom, layout, press, tinyBox } from "./tiny.dom.helpers.ts";

const realLoader = { ...loader };
const realFetch = globalThis.fetch;
let load: () => Promise<unknown>;
/** What `loadedMonaco` gives: the editor once it is loaded. */
let here: unknown = null;
let mounts: { value: string; disposed: number; scrolled: [number, number][]; revealed: number[]; relayouts: number; edit(v: string): void }[] = [];
const roots: Root[] = [];
let restore: () => void;

const fakeMonaco = {
  mountEditor: (_el: unknown, o: { value: string }) => {
    let changed = (_v: string) => {};
    const m = { value: o.value, disposed: 0, scrolled: [] as [number, number][], revealed: [] as number[], relayouts: 0, edit: (v: string) => { m.value = v; changed(v); } };
    mounts.push(m);
    return {
      getValue: () => m.value, setValue() {}, onChange: (f: (v: string) => void) => { changed = f; }, onSave() {}, replaceKeepingUndo() {}, focus() {},
      revealLine: (line: number) => void m.revealed.push(line), relayout: () => void m.relayouts++,
      scrollTo: (top: number, left: number) => void m.scrolled.push([top, left]), dispose: () => { m.disposed++; },
    };
  },
};

beforeAll(() => {
  restore = installTinyDom();
  void mock.module("../src/web/lib/workspace.monaco.load.ts", () => ({ ...realLoader, loadMonaco: () => load(), loadedMonaco: () => here }));
});
afterEach(() => {
  for (const r of roots.splice(0)) flushSync(() => r.unmount());
  mounts = [];
  here = null;
  globalThis.fetch = realFetch;
});
afterAll(() => {
  void mock.module("../src/web/lib/workspace.monaco.load.ts", () => realLoader);
  restore();
});

interface Node { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?(k: string): string | null; hasAttribute?(k: string): boolean }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const find = (box: HTMLElement, f: (n: Node) => boolean) => all(box as unknown as Node).filter(f);
const plain = (box: HTMLElement) => find(box, (n) => n.hasAttribute?.("data-plain-text") === true);
const bars = (box: HTMLElement) => find(box, (n) => n.getAttribute?.("class")?.includes("animate-pulse") === true);
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

async function open(text: string, path = "README.md") {
  globalThis.fetch = (async () => Response.json({ text, etag: "e1", path })) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(<EditorPane root="p" path={path} active onDirty={() => {}} onMention={() => {}} />));
  await tick();
  return { box, root };
}

test("the text is on screen with line numbers while the editor never arrives", async () => {
  load = () => new Promise(() => {});
  const { box } = await open("# Title\n\nbody");
  expect(plain(box)).toHaveLength(1);
  const rows = plain(box)[0]!.childNodes;
  expect(rows.map((r) => r.childNodes[0]!.textContent)).toEqual(["1", "2", "3"]);
  expect(rows.map((r) => r.childNodes[1]!.textContent)).toEqual(["# Title", "", "body"]);
  expect(rows[0]!.childNodes[0]!.getAttribute!("aria-hidden")).toBe("true");
  expect(bars(box)).toHaveLength(0);
  expect(find(box, (n) => n.getAttribute?.("role") === "status" && n.getAttribute("class") === "sr-only")[0]!.textContent).toBe("Loading editor…");
});

test("the editor replaces the plain view and takes over its scroll position", async () => {
  let arrive!: (m: unknown) => void;
  load = () => new Promise((r) => { arrive = r; });
  const { box } = await open("a\nb", "a.ts");
  const view = plain(box)[0] as unknown as Record<string, unknown>;
  const props = Object.entries(view).find(([k]) => k.startsWith("__reactProps$"))![1] as { onScroll: (e: object) => void };
  props.onScroll({ currentTarget: { scrollTop: 120, scrollLeft: 7 } });
  arrive(fakeMonaco);
  await tick();
  expect(plain(box)).toHaveLength(0);
  expect(mounts).toHaveLength(1);
  expect(mounts[0]!.scrolled).toEqual([[120, 7]]);
});

test("a failed load keeps the text under the message, and Try again works", async () => {
  load = () => Promise.reject(new Error("no editor"));
  const { box } = await open("kept");
  expect(box.textContent).toContain("no editor");
  expect(plain(box)[0]!.textContent).toContain("kept");
  load = () => Promise.resolve(fakeMonaco);
  press(box, "Try again");
  await tick();
  expect(plain(box)).toHaveLength(0);
  expect(mounts).toHaveLength(1);
});

test("Preview works before the editor is there, and Edit goes back to the plain text", async () => {
  load = () => new Promise(() => {});
  const { box } = await open("# Title");
  flushSync(() => press(box, "Preview"));
  expect(find(box, (n) => n.nodeName === "ARTICLE")).toHaveLength(1);
  flushSync(() => press(box, "Edit"));
  expect(find(box, (n) => n.nodeName === "ARTICLE")).toHaveLength(0);
  expect(plain(box)).toHaveLength(1);
});

test("closing the file before the editor arrives mounts nothing", async () => {
  let arrive!: (m: unknown) => void;
  load = () => new Promise((r) => { arrive = r; });
  const { root } = await open("x");
  flushSync(() => root.unmount());
  roots.pop();
  arrive(fakeMonaco);
  await tick();
  expect(mounts).toHaveLength(0);
});

/** The editor is loaded; `seen` counts every plain view React creates, painted or not. */
function loaded() {
  here = fakeMonaco;
  load = () => Promise.resolve(fakeMonaco);
  const doc = globalThis.document as unknown as { createElement: (n: string) => { setAttribute(k: string, v: string): void } };
  const create = doc.createElement;
  const seen = { plain: 0, restore: () => { doc.createElement = create; } };
  doc.createElement = (name) => {
    const el = create.call(doc, name);
    const set = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => { if (k === "data-plain-text") seen.plain++; set(k, v); };
    return el;
  };
  return seen;
}
const pane = (path: string, more: { root?: string; active?: boolean; reveal?: { line: number; n: number } } = {}) =>
  <EditorPane root="p" path={path} active onDirty={() => {}} onMention={() => {}} {...more} />;

test("a loaded editor is there with the text, with no plain view or loading text, and saves", async () => {
  const seen = loaded();
  const puts: string[] = [];
  try {
    const { box, root } = await open("a\nb", "a.ts");
    expect(seen.plain).toBe(0);
    expect(mounts.map((m) => [m.value, m.disposed])).toEqual([["a\nb", 0]]);
    expect(box.textContent).not.toContain("Loading editor");
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { puts.push(String(init?.body)); return Response.json({ etag: "e2", tracked: true }); }) as unknown as typeof fetch;
    flushSync(() => mounts[0]!.edit("changed"));
    flushSync(() => press(box, "Save"));
    await tick();
    expect(puts).toHaveLength(1);
    expect(puts[0]).toContain("changed");
    // Closing with an unsaved edit saves it before the editor goes away.
    flushSync(() => mounts[0]!.edit("last words"));
    flushSync(() => root.unmount());
    roots.pop();
    await tick();
    expect(puts).toHaveLength(2);
    expect(puts[1]).toContain("last words");
    expect(mounts[0]!.disposed).toBe(1);
  } finally {
    seen.restore();
  }
});

test("a loaded editor shows the line asked for, and Preview works at once", async () => {
  const seen = loaded();
  try {
    globalThis.fetch = (async () => Response.json({ text: "# Title", etag: "e1", path: "a.md" })) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    roots.push(root);
    flushSync(() => root.render(pane("a.md", { reveal: { line: 3, n: 1 } })));
    await tick();
    expect(mounts[0]!.revealed).toEqual([3]);
    flushSync(() => press(box, "Preview"));
    expect(find(box, (n) => n.nodeName === "ARTICLE")[0]!.textContent).toContain("Title");
    flushSync(() => press(box, "Edit"));
    expect(find(box, (n) => n.nodeName === "ARTICLE")).toHaveLength(0);
    expect(mounts.map((m) => m.disposed)).toEqual([0]);
    expect(seen.plain).toBe(0);
  } finally {
    seen.restore();
  }
});

test("a file read again replaces the loaded editor once, and a hidden tab is measured when shown", async () => {
  const seen = loaded();
  try {
    const { root } = await open("old", "a.ts");
    globalThis.fetch = (async () => Response.json({ text: "new", etag: "e2", path: "a.ts" })) as unknown as typeof fetch;
    flushSync(() => root.render(pane("a.ts", { root: "q", active: false })));
    await tick();
    expect(mounts.map((m) => [m.value, m.disposed])).toEqual([["old", 1], ["new", 0]]);
    expect(mounts[1]!.relayouts).toBe(0);
    flushSync(() => root.render(pane("a.ts", { root: "q" })));
    expect(mounts[1]!.relayouts).toBe(1);
    expect(seen.plain).toBe(0);
  } finally {
    seen.restore();
  }
});

test("after Try again worked, the next file opens straight in the editor", async () => {
  load = () => Promise.reject(new Error("no editor"));
  const { box } = await open("kept", "a.ts");
  load = () => Promise.resolve(fakeMonaco);
  press(box, "Try again");
  await tick();
  expect(mounts).toHaveLength(1);
  const seen = loaded();
  try {
    await open("next", "b.ts");
    expect(mounts.map((m) => m.value)).toEqual(["kept", "next"]);
    expect(seen.plain).toBe(0);
  } finally {
    seen.restore();
  }
});

test("grey bars appear only when the text takes longer than 150 ms", async () => {
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(<EditorPane root="p" path="slow.ts" active onDirty={() => {}} onMention={() => {}} />));
  await tick(50);
  expect(bars(box)).toHaveLength(0);
  await tick(200);
  expect(bars(box).length).toBeGreaterThan(0);
});

test("lines: empty file, Windows ends, BOM, and the two limits", () => {
  expect(plainLines("")).toEqual([""]);
  expect(plainLines(`${String.fromCharCode(0xfeff)}a\r\nb\r\n`)).toEqual(["a", "b", ""]);
  const long = plainLines("x\n".repeat(50_000));
  expect(long).toHaveLength(PLAIN_MAX_LINES);
  expect(plainLines("y".repeat(500_000))).toEqual(["y".repeat(PLAIN_MAX_CHARS)]);
  // The character limit falls inside the second line, so that line is left out whole.
  expect(plainLines(`${"a".repeat(PLAIN_MAX_CHARS - 10)}\r\n${"b".repeat(100)}`)).toEqual(["a".repeat(PLAIN_MAX_CHARS - 10)]);
});

test("markup is shown literally, only prose wraps, and the view is not focusable by Tab", () => {
  const view = (wrap: boolean) => renderToStaticMarkup(<PlainText text={"<script>&amp;</script>"} wrap={wrap} onScroll={() => {}} />);
  expect(view(false)).toContain("&lt;script&gt;&amp;amp;&lt;/script&gt;");
  expect(view(false)).toContain('tabindex="-1"');
  expect(view(false)).not.toContain("pre-wrap");
  expect(view(true)).not.toContain("pre-wrap");
  expect(view(true)).toContain("[scrollbar-width:none]");
});

test("a wrapped file is broken into the editor's rows from the measured width, before anything is painted", () => {
  const proto = Object.getPrototypeOf(tinyBox()) as { getBoundingClientRect: () => unknown };
  const measure = proto.getBoundingClientRect;
  const clientWidth = layout.clientWidth;
  // 50 px of gutter, 10 px for one character, and room for 20 columns beside the scroll bar and the cursor.
  proto.getBoundingClientRect = function (this: { textContent: string }) {
    return { width: this.textContent === "n" ? 10 : this.textContent === "ｍ" ? 20 : 50 };
  };
  layout.clientWidth = () => 262;
  try {
    const box = tinyBox();
    const root = createRoot(box);
    roots.push(root);
    flushSync(() => root.render(<PlainText text="  - the demo tool reads a folder" wrap onScroll={() => {}} />));
    const parts = plain(box)[0]!.childNodes[0]!.childNodes[1]!.childNodes;
    expect(parts.map((p) => p.textContent)).toEqual(["  - the demo tool ", "reads a folder"]);
    expect((parts[1] as unknown as { style: { paddingLeft?: string } }).style.paddingLeft).toBe("2ch");
  } finally {
    proto.getBoundingClientRect = measure;
    layout.clientWidth = clientWidth;
  }
});

test("reveal scrolls the line to the middle, and past the end to the last line", () => {
  const proto = Object.getPrototypeOf(tinyBox()) as object;
  Object.defineProperties(proto, {
    offsetTop: { configurable: true, get(this: { parentNode: { childNodes: unknown[] } }) { return this.parentNode.childNodes.indexOf(this) * 20; } },
    offsetHeight: { configurable: true, get: () => 20 },
  });
  try {
    const box = tinyBox();
    const root = createRoot(box);
    roots.push(root);
    const text = Array.from({ length: 1000 }, (_, i) => `l${i + 1}`).join("\n");
    const draw = (line?: number) => flushSync(() => root.render(<PlainText text={text} wrap={false} reveal={line ? { line, n: 1 } : undefined} onScroll={() => {}} />));
    draw();
    const view = plain(box)[0] as unknown as { clientHeight: number; scrollTop: number };
    view.clientHeight = 400;
    draw(500);
    expect(view.scrollTop).toBe(499 * 20 - 190);
    draw(99_999);
    expect(view.scrollTop).toBe(999 * 20 - 190);
  } finally {
    Reflect.deleteProperty(proto, "offsetTop");
    Reflect.deleteProperty(proto, "offsetHeight");
  }
});

// The real loader from here on: a fresh copy of the module each time, with stand-ins for the script's address and the stylesheet link.
const SCRIPT = "/assets/monaco/workspace.monaco.js";
let copies = 0;
const freshLoader = async () => (await import(`../src/web/lib/workspace.monaco.load.ts?copy=${++copies}`)) as typeof loader;

function fakePage() {
  const doc = globalThis.document as unknown as Record<string, unknown>;
  const old = { createElement: doc.createElement as (n: string) => unknown, querySelector: doc.querySelector, head: doc.head };
  const links: { sheet: object | null; fire(type: "load" | "error"): void }[] = [];
  doc.createElement = (name: string) => {
    if (name !== "link") return old.createElement(name);
    const heard: [string, () => void][] = [];
    const link = {
      sheet: null as object | null,
      addEventListener: (type: string, f: () => void) => void heard.push([type, f]),
      remove: () => void links.splice(links.indexOf(link), 1),
      fire: (type: "load" | "error") => { if (type === "load") link.sheet = {}; for (const [t, f] of [...heard]) if (t === type) f(); },
    };
    return link;
  };
  doc.head = { append: (l: (typeof links)[number]) => void links.push(l) };
  doc.querySelector = () => links[0] ?? null;
  return { links, restore: () => Object.assign(doc, old) };
}

// First of these on purpose: until a test below stands in for it, the script's own address does not exist here, so it fails for real.
test("after a failed script or stylesheet, the next try asks a new address", async () => {
  const page = fakePage();
  const asked: string[] = [];
  void mock.module(`${SCRIPT}?try=2`, () => { asked.push("?try=2"); return fakeMonaco; });
  void mock.module(`${SCRIPT}?try=3`, () => { asked.push("?try=3"); return fakeMonaco; });
  try {
    const fresh = await freshLoader();
    await expect(fresh.loadMonaco()).rejects.toThrow("could not be loaded");
    page.links[0]!.fire("load");
    expect((await fresh.loadMonaco()).mountEditor).toBe(fakeMonaco.mountEditor as never);
    expect(asked).toEqual(["?try=2"]);
    // A new page: the script arrives, the stylesheet does not.
    page.links.length = 0;
    const other = await freshLoader();
    void mock.module(SCRIPT, () => fakeMonaco);
    const styleless = other.loadMonaco();
    await tick();
    page.links[0]!.fire("error");
    await expect(styleless).rejects.toThrow("could not be loaded");
    expect(page.links).toHaveLength(0);
    const again = other.loadMonaco();
    page.links[0]!.fire("load");
    await again;
    expect(page.links).toHaveLength(1);
  } finally {
    page.restore();
  }
});

test("warm-up twice and a file opened import the script once, with one stylesheet link", async () => {
  const page = fakePage();
  const g = globalThis as unknown as { window: Record<string, unknown> };
  let imports = 0;
  void mock.module(SCRIPT, () => { imports++; return fakeMonaco; });
  try {
    const fresh = await freshLoader();
    g.window.requestIdleCallback = (run: () => void) => run();
    fresh.warmMonaco();
    delete g.window.requestIdleCallback;
    fresh.warmMonaco(); // the timer stands in where the browser has no idle callback
    load = () => fresh.loadMonaco();
    await open("a", "a.ts");
    await tick(300);
    page.links[0]!.fire("load");
    await tick();
    expect(mounts).toHaveLength(1);
    expect(imports).toBe(1);
    expect(page.links).toHaveLength(1);
  } finally {
    delete g.window.requestIdleCallback;
    page.restore();
  }
});

test("a data saver gets no warm-up", async () => {
  const page = fakePage();
  const g = globalThis as unknown as { navigator: object };
  Object.defineProperty(g.navigator, "connection", { value: { saveData: true }, configurable: true });
  try {
    (await freshLoader()).warmMonaco();
    await tick(300);
    expect(page.links).toHaveLength(0);
  } finally {
    Reflect.deleteProperty(g.navigator, "connection");
    page.restore();
  }
});

test("a late stylesheet holds the editor back", async () => {
  const page = fakePage();
  void mock.module(SCRIPT, () => fakeMonaco);
  try {
    let done = false;
    const fresh = await freshLoader();
    const loading = fresh.loadMonaco().then(() => { done = true; });
    await tick(30);
    expect(done).toBe(false);
    expect(fresh.loadedMonaco()).toBeNull();
    page.links[0]!.fire("load");
    await loading;
    expect(done).toBe(true);
    expect(fresh.loadedMonaco()?.mountEditor).toBe(fakeMonaco.mountEditor as never);
  } finally {
    page.restore();
  }
});
