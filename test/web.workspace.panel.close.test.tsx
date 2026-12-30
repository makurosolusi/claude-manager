import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { WorkspacePanel } from "../src/web/components/workspace.panel.tsx";
import * as fs from "../src/web/lib/workspace.fs.ts";
import * as loader from "../src/web/lib/workspace.monaco.load.ts";
import type { PanelController } from "../src/web/lib/workspace.panel.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const realLoader = { ...loader };
const realFs = { ...fs };
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
const roots: Root[] = [];
let restore: () => void;
let unstub: () => void;
/** The editors mounted so far, by file. */
let editors: Record<string, { edit(v: string): void; cmdS(): void }> = {};
/** Every write asked of the server; each waits for the test to answer it. */
let puts: { path: string; text: string; answer(status: number): void }[] = [];
let setPanelOpen: (open: boolean) => void;
/** Set while the editor is still on its way; resolving it delivers the editor. */
let loading: Promise<unknown> | null = null;
/** Text put into an editor from disk, by file. */
let shown: Record<string, string> = {};
let disk = { text: "old", etag: "e1" };
let reads = 0;
let fsChanged: ((paths: readonly string[] | null) => void)[] = [];

const fakeMonaco = {
  mountEditor: (_el: unknown, o: { value: string; path: string }) => {
    let value = o.value;
    let changed = (_v: string) => {};
    let save = () => {};
    editors[o.path] = { edit: (v) => { value = v; changed(v); }, cmdS: () => save() };
    return { getValue: () => value, setValue() {}, onChange: (f: (v: string) => void) => { changed = f; }, onSave: (f: () => void) => { save = f; },replaceKeepingUndo(v: string) { value = v; shown[o.path] = v; },focus() {}, revealLine() {}, relayout() {}, scrollTo() {}, dispose() {} };
  },
};

beforeAll(() => {
  restore = installTinyDom();
  unstub = stubDialog();
  // The conflict notice is a toast, which puts its region on the body.
  (document.body as unknown as { append: () => void }).append = () => {};
  void mock.module("../src/web/lib/workspace.monaco.load.ts", () => ({ ...realLoader, loadMonaco: () => loading ?? Promise.resolve(fakeMonaco), loadedMonaco: () => (loading ? null : fakeMonaco), warmMonaco() {} }));
  void mock.module("../src/web/lib/workspace.fs.ts", () => ({ ...realFs, useFsEvents: (_root: string, cb: (paths: readonly string[] | null) => void) => { fsChanged.push(cb); } }));
  globalThis.WebSocket = class { send() {} close() {} addEventListener() {} removeEventListener() {} } as unknown as typeof WebSocket;
});
afterEach(() => {
  for (const r of roots.splice(0)) flushSync(() => r.unmount());
  editors = {};
  puts = [];
  loading = null;
  shown = {};
  disk = { text: "old", etag: "e1" };
  reads = 0;
  fsChanged = [];
  globalThis.fetch = realFetch;
});
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 50)); // React's last scheduled work still wants the page
  Reflect.deleteProperty(document.body, "append");
  void mock.module("../src/web/lib/workspace.monaco.load.ts", () => realLoader);
  void mock.module("../src/web/lib/workspace.fs.ts", () => realFs);
  globalThis.WebSocket = realSocket;
  unstub();
  restore();
});

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

interface Node { childNodes: Node[]; nodeName: string; textContent: string; open?: boolean; getAttribute?(k: string): string | null }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const find = (box: HTMLElement, f: (n: Node) => boolean) => all(box as unknown as Node).filter(f);
const tabs = (box: HTMLElement) => find(box, (n) => n.getAttribute?.("role") === "tab" && !!n.getAttribute("title")?.endsWith(".ts")).map((n) => n.getAttribute!("title"));
const questions = (box: HTMLElement) => find(box, (n) => n.nodeName === "DIALOG" && n.open === true).map((n) => n.textContent);

function Harness() {
  const [open, setOpen] = useState(true);
  const [file, setFile] = useState<string | null>("a.ts");
  setPanelOpen = setOpen;
  const ctl = { open, setOpen, tab: "editor", setTab() {}, file, setFile, entry: null } as unknown as PanelController;
  return (
    <>
      <button type="button" onClick={() => setFile("b.ts")}>show b</button>
      <WorkspacePanel ctl={ctl} rootId="p" changes={{ entries: [], reload() {} } as never} onMention={() => {}} onMentionItems={() => {}} onAsk={() => {}} />
    </>
  );
}

async function openPanel() {
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = new URL(String(url), "http://localhost");
    if (u.pathname === "/api/session") return Response.json({});
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { text: string; path?: string };
      return new Promise<Response>((done) => {
        puts.push({ path: body.path ?? u.searchParams.get("path") ?? "", text: body.text, answer: (status) => done(Response.json(status === 200 ? { etag: "e2", tracked: true } : { error: "nope", code: status === 409 ? "changed-since" : "failed" }, { status })) });
      });
    }
    const path = u.searchParams.get("path") ?? "";
    if (path.endsWith(".ts")) { reads++; return Response.json({ ...disk, path }); }
    return Response.json({ error: "none" }, { status: 404 });
  }) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(<Harness />));
  await tick();
  return box;
}
const type = (path: string, text: string) => flushSync(() => editors[path]!.edit(text));
const close = (box: HTMLElement, path: string) => flushSync(() => press(box, `Close ${path}`));

test("x right after typing saves once and closes without a question, even when pressed twice", async () => {
  const box = await openPanel();
  type("a.ts", "new");
  close(box, "a.ts");
  await tick();
  close(box, "a.ts");
  await tick();
  expect(puts.map((p) => p.text)).toEqual(["new"]);
  expect(tabs(box)).toEqual(["a.ts"]);
  expect(questions(box)).toEqual([]);
  puts[0]!.answer(200);
  await tick();
  expect(tabs(box)).toEqual([]);
  expect(questions(box)).toEqual([]);
  expect(puts).toHaveLength(1);
});

test("a tab with nothing unsaved closes at once, with no save", async () => {
  const box = await openPanel();
  close(box, "a.ts");
  expect(tabs(box)).toEqual([]);
  expect(puts).toEqual([]);
});

/** Types in a.ts, presses Save and has the server refuse it. */
async function failedSave() {
  const box = await openPanel();
  type("a.ts", "new");
  flushSync(() => press(box, "Save"));
  await tick();
  puts[0]!.answer(500);
  await tick();
  return box;
}

test("after a failed save, Save and Cmd/Ctrl+S each send it again, one request at a time", async () => {
  const box = await failedSave();
  flushSync(() => press(box, "Save"));
  flushSync(() => press(box, "Save"));
  flushSync(() => editors["a.ts"]!.cmdS());
  await tick();
  expect(puts).toHaveLength(2);
  puts[1]!.answer(500);
  await tick();
  flushSync(() => editors["a.ts"]!.cmdS());
  await tick();
  expect(puts.map((p) => p.text)).toEqual(["new", "new", "new"]);
});

test("x on a tab whose save failed tries once more per click: failure asks, success closes", async () => {
  const box = await failedSave();
  close(box, "a.ts");
  close(box, "a.ts");
  await tick();
  expect(puts).toHaveLength(2);
  expect(questions(box)).toEqual([]);
  puts[1]!.answer(500);
  await tick(900); // past the autosave delay: nothing tries by itself
  expect(puts).toHaveLength(2);
  expect(questions(box)).toHaveLength(1);
  flushSync(() => press(box, "Keep editing"));
  close(box, "a.ts");
  await tick();
  expect(puts).toHaveLength(3);
  puts[2]!.answer(200);
  await tick();
  expect(tabs(box)).toEqual([]);
  expect(questions(box)).toEqual([]);
});

test("Close without saving after a failed save sends nothing on the way out", async () => {
  const box = await failedSave();
  close(box, "a.ts");
  await tick();
  puts[1]!.answer(500);
  await tick();
  flushSync(() => press(box, "Close without saving"));
  await tick(900);
  expect(tabs(box)).toEqual([]);
  expect(puts).toHaveLength(2);
});

test("a failed save asks; Keep editing keeps the tab, Close without saving closes it without another write", async () => {
  const box = await openPanel();
  type("a.ts", "new");
  close(box, "a.ts");
  await tick();
  puts[0]!.answer(500);
  await tick();
  expect(questions(box)[0]).toContain('Close "a.ts" without saving?');
  flushSync(() => press(box, "Keep editing"));
  expect(questions(box)).toEqual([]);
  expect(tabs(box)).toEqual(["a.ts"]);
  close(box, "a.ts");
  await tick();
  puts[1]!.answer(500);
  await tick();
  flushSync(() => press(box, "Close without saving"));
  await tick();
  expect(tabs(box)).toEqual([]);
  expect(puts).toHaveLength(2);
});

test("a file changed on disk is not overwritten: the question appears", async () => {
  const box = await openPanel();
  type("a.ts", "mine");
  close(box, "a.ts");
  await tick();
  puts[0]!.answer(409);
  await tick();
  expect(questions(box)).toHaveLength(1);
  expect(tabs(box)).toEqual(["a.ts"]);
  expect(puts).toHaveLength(1);
});

test("the question waits while the panel is hidden", async () => {
  const box = await openPanel();
  type("a.ts", "new");
  close(box, "a.ts");
  await tick();
  flushSync(() => setPanelOpen(false));
  puts[0]!.answer(500);
  await tick();
  expect(questions(box)).toEqual([]);
  flushSync(() => setPanelOpen(true));
  await tick();
  expect(questions(box)).toHaveLength(1);
});

test("closing the hidden one of two unsaved tabs saves and closes that one only", async () => {
  const box = await openPanel();
  type("a.ts", "first");
  flushSync(() => press(box, "show b"));
  await tick();
  // Leaving the tab already started a.ts's save; b.ts is typed in and on screen.
  type("b.ts", "second");
  close(box, "a.ts");
  await tick();
  expect(puts.map((p) => p.text)).toEqual(["first"]);
  puts[0]!.answer(200);
  await tick();
  expect(tabs(box)).toEqual(["b.ts"]);
  expect(questions(box)).toEqual([]);
  expect(puts).toHaveLength(1);
});

/** Types in a.ts and lets the autosave find the file gone. */
async function deletedOnDisk() {
  const box = await openPanel();
  type("a.ts", "new");
  await tick(900);
  puts[0]!.answer(404);
  await tick();
  return box;
}

test("x after the file was deleted asks and writes nothing, even when it was written again; Save still recreates it", async () => {
  const box = await deletedOnDisk();
  disk = { text: "theirs", etag: "e9" }; // another program, before its change event lands
  close(box, "a.ts");
  await tick(0); // two clicks are two events: React renders between them
  close(box, "a.ts");
  await tick();
  expect(puts).toHaveLength(1);
  expect(questions(box)).toHaveLength(1);
  flushSync(() => press(box, "Keep editing"));
  expect(questions(box)).toEqual([]);
  flushSync(() => press(box, "Save"));
  await tick();
  expect(puts).toHaveLength(2);
  puts[1]!.answer(200);
  await tick();
  close(box, "a.ts");
  expect(tabs(box)).toEqual([]);
});

test("typing after the file was deleted recreates nothing by itself, also not after another failure", async () => {
  const box = await deletedOnDisk();
  type("a.ts", "newer");
  await tick(900);
  expect(puts).toHaveLength(1);
  flushSync(() => editors["a.ts"]!.cmdS());
  await tick();
  puts[1]!.answer(500);
  await tick();
  close(box, "a.ts");
  await tick();
  expect(questions(box)).toHaveLength(1);
  flushSync(() => press(box, "Close without saving"));
  await tick(900);
  expect(tabs(box)).toEqual([]);
  expect(puts).toHaveLength(2);
});

test("two saves that end together close both tabs", async () => {
  const box = await openPanel();
  type("a.ts", "first");
  flushSync(() => press(box, "show b"));
  await tick();
  type("b.ts", "second");
  close(box, "a.ts");
  close(box, "b.ts");
  await tick();
  expect(puts).toHaveLength(2);
  puts[0]!.answer(200);
  puts[1]!.answer(200);
  await tick();
  expect(tabs(box)).toEqual([]);
  expect(questions(box)).toEqual([]);
});

test.each([true, false])("a change while the editor loads (%p) is read once it is ready", async (changed) => {
  let ready!: () => void;
  loading = new Promise((done) => { ready = () => done(fakeMonaco); });
  const box = await openPanel();
  if (changed) {
    disk = { text: "theirs", etag: "e9" };
    flushSync(() => fsChanged.at(-1)!(["a.ts"]));
  }
  const before = reads;
  ready();
  await tick();
  expect(reads - before).toBe(changed ? 1 : 0);
  expect(shown["a.ts"]).toBe(changed ? "theirs" : undefined);
  expect(questions(box)).toEqual([]);
});
