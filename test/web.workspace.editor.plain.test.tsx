import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PLAIN_MAX_CHARS, PLAIN_MAX_LINES, PlainText, plainLines } from "../src/web/components/workspace.editor.plain.tsx";
import { EditorPane } from "../src/web/components/workspace.editor.tsx";
import * as loader from "../src/web/lib/workspace.monaco.load.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const realLoader = { ...loader };
const realFetch = globalThis.fetch;
let load: () => Promise<unknown>;
let mounts: { value: string; disposed: boolean; scrolled: [number, number][] }[] = [];
const roots: Root[] = [];
let restore: () => void;

const fakeMonaco = {
  mountEditor: (_el: unknown, o: { value: string }) => {
    const m = { value: o.value, disposed: false, scrolled: [] as [number, number][] };
    mounts.push(m);
    return {
      getValue: () => m.value, setValue() {}, onChange() {}, onSave() {}, replaceKeepingUndo() {}, revealLine() {}, focus() {}, relayout() {},
      scrollTo: (top: number, left: number) => void m.scrolled.push([top, left]), dispose: () => { m.disposed = true; },
    };
  },
};

beforeAll(() => {
  restore = installTinyDom();
  void mock.module("../src/web/lib/workspace.monaco.load.ts", () => ({ ...realLoader, loadMonaco: () => load() }));
});
afterEach(() => {
  for (const r of roots.splice(0)) flushSync(() => r.unmount());
  mounts = [];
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
  expect(plainLines("﻿a\r\nb\r\n")).toEqual(["a", "b", ""]);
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
  expect(view(true)).toContain("whitespace-pre-wrap");
});

test("warm-up loads once when idle, not on a data saver, and only logs a failure", async () => {
  // `warmMonaco` is the real one; the load it asks for is this file's stand-in (mock.module rebinds it inside the module too).
  const g = globalThis as unknown as { window: Record<string, unknown>; navigator: Record<string, unknown> };
  let loads = 0;
  load = () => { loads++; return Promise.reject(new Error("offline")); };
  const logged: unknown[] = [];
  const debug = console.debug;
  console.debug = (...a: unknown[]) => void logged.push(a[0]);
  g.window.requestIdleCallback = (run: () => void) => run();
  try {
    Object.defineProperty(g.navigator, "connection", { value: { saveData: true }, configurable: true });
    realLoader.warmMonaco();
    expect(loads).toBe(0);
    Object.defineProperty(g.navigator, "connection", { value: undefined, configurable: true });
    realLoader.warmMonaco();
    delete g.window.requestIdleCallback;
    realLoader.warmMonaco(); // the timer stands in where the browser has no idle callback
    expect(loads).toBe(1);
    await tick(300);
    expect(loads).toBe(2);
    expect(logged).toEqual(["editor warm-up failed", "editor warm-up failed"]);
  } finally {
    console.debug = debug;
    delete g.navigator.connection;
    delete g.window.requestIdleCallback;
  }
});
