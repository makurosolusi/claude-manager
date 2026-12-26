// Pages that read for themselves (T-1774): what was filled is there on the first draw when he comes back, a failed read removes
// nothing, and private messages never reach the copy that outlives a reload.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { resetStore } from "../src/web/lib/api.store.ts";
import { useNotesList } from "../src/web/lib/notes.list.use.ts";
import { useOpenNote } from "../src/web/lib/notes.open.use.ts";
import { dropTab, readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["sessionStorage", "localStorage", "fetch", "WebSocket"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const boxes = new Map<string, string>();

/** What every request is answered with now; a request it gives nothing for stays open. */
let answer: (url: string, init?: RequestInit) => Response | undefined;
const waiting: { url: string; resolve: (r: Response) => void }[] = [];
let restore = () => {};
let quiet: { mockRestore(): void }[] = [];
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  put("sessionStorage", storage);
  put("localStorage", storage);
  put("WebSocket", class { readyState = 0; send() {} close() {} addEventListener() {} });
  put("fetch", (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const now = url.startsWith("/api/session") ? Response.json({ token: "test-token" }) : answer(url, init);
    return now ? Promise.resolve(now) : new Promise<Response>((resolve) => waiting.push({ url, resolve }));
  });
  quiet = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "debug").mockImplementation(() => {})];
});
beforeEach(() => { boxes.clear(); waiting.length = 0; answer = () => undefined; readTab({ viewer: "viewer-a", privacy: false }); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  for (const q of quiet) q.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

/** Draws `use` and gives what it returned on its latest draw; `first` is the very first one. */
function draw<T>(use: () => T): { first: T; now: () => T } {
  const seen: T[] = [];
  function Probe() { seen.push(use()); return null; }
  root = createRoot(tinyBox());
  flushSync(() => root!.render(<Probe />));
  return { first: seen[0]!, now: () => seen.at(-1)! };
}
function close() { flushSync(() => root?.unmount()); root = null; }
const settle = () => Bun.sleep(20);
/** The tab's copy as a reload would write it. */
const tabCopy = () => { writeTab(); return boxes.get(TAB_KEY) ?? ""; };

const FILTER = { scope: "all", kind: null, tag: null, by: null, author: null, q: "" } as never;
const META = { id: "n1", project: "_global", title: "Shopping", tags: [], pinned: false };
const note = (body: string, etag: string) => ({ note: { ...META, path: "a.md", template: "none", created: "", updated: "", body, etag, spoken: [{ at: 1, text: "spoken words" }] }, etag });
const listed = (url: string) => (url.includes("/api/notes?") ? Response.json({ items: [META], total: 1, authors: [] }) : undefined);
const opened = (body: string, etag: string) => (url: string, init?: RequestInit) => (url.endsWith("/api/notes/n1") && (init?.method ?? "GET") === "GET" ? Response.json(note(body, etag)) : undefined);

test("the note list is there on the first draw, and a failed read keeps it", async () => {
  answer = listed;
  const a = draw(() => useNotesList(FILTER, false, 0));
  expect(a.first.loading).toBe(true);
  await settle();
  close();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  const b = draw(() => useNotesList(FILTER, false, 0));
  expect(b.first).toMatchObject({ loading: false, total: 1, items: [{ title: "Shopping" }] });
  await settle();
  expect(b.now().items).toHaveLength(1);
  expect(b.now().error).not.toBeNull();
});

test("an opened note is there on the first draw, without the spoken words", async () => {
  answer = opened("milk", "e1");
  const a = draw(() => useOpenNote("n1"));
  await settle();
  expect(a.now().body).toBe("milk");
  close();
  answer = () => undefined;
  const b = draw(() => useOpenNote("n1"));
  expect(b.first).toMatchObject({ body: "milk", title: "Shopping", loading: false });
  expect(b.first.note?.spoken).toBeUndefined();
});

test("a failed read of a held note leaves it on screen; a note that is gone does not stay", async () => {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk", loadError: null });
  close();
  answer = () => Response.json({ error: "no such note" }, { status: 404 });
  const c = draw(() => useOpenNote("n1"));
  await settle();
  expect(c.now()).toMatchObject({ note: null, loadGone: true });
});

test("words typed on a held note stay, and are saved only against the version they were written on", async () => {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = () => undefined;
  const b = draw(() => useOpenNote("n1"));
  const sent: (string | null)[] = [];
  b.now().edit({ body: "milk and eggs" });
  const saved = b.now().flush();
  await settle();
  expect(sent).toEqual([]);
  answer = (_url, init) => {
    sent.push(new Headers(init?.headers).get("If-Match"));
    return Response.json({ error: "conflict" }, { status: 409 });
  };
  waiting.find((w) => w.url.endsWith("/api/notes/n1"))!.resolve(Response.json(note("bread", "e2")));
  expect(await saved).toBe(false);
  await settle();
  expect(sent).toEqual(["e1"]);
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "conflict" });
});

test("a fresh answer replaces a held note he did not touch", async () => {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = opened("bread", "e2");
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "bread", save: "saved" });
});

test("the notes names are not written to the tab's copy until view.tab.allow.ts lists them", async () => {
  answer = (url, init) => listed(url) ?? opened("milk", "e1")(url, init);
  draw(() => [useNotesList(FILTER, false, 0), useOpenNote("n1")]);
  await settle();
  expect(tabCopy()).not.toContain("spoken words");
});
