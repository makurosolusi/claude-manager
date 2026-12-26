// The pictures of the Results card (T-1774): the first page is there on the first draw after a page change and after a reload, and
// until a read said so it never says that the chat has none.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ChatAttachments } from "../src/web/components/chat.attachments.list.tsx";
import { hold, resetStore, seed } from "../src/web/lib/api.store.ts";
import { tabData } from "../src/web/lib/view.tab.allow.ts";
import { dropTab, readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const me = { viewer: "viewer-a", privacy: false };
const item = (n: number) => ({ key: "a".repeat(64), mime: "application/zip", size: 10, uuid: `u${n}`, idx: 0, kind: "user", by: "device-7f3a", at: 0, name: `item-${n}.zip`, path: "/Users/someone/store" });

const names = ["sessionStorage", "localStorage", "fetch"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const boxes = new Map<string, string>();
/** What GET /api/attachments does now. */
let answer: () => Promise<Response>;
const out = () => new Promise<Response>(() => {});
let restore = () => {};
let quiet: { mockRestore(): void };
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  put("sessionStorage", storage);
  put("localStorage", storage);
  put("fetch", (input: unknown) => (String(input).startsWith("/api/attachments") ? answer() : Promise.resolve(Response.json({ token: "tok", write: true })))); // test-only token
  quiet = spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => { boxes.clear(); readTab(me); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  quiet.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?(k: string): string | null }
let box: Node;
const noop = () => {};
function draw(managerId = "m1", view: "list" | "grid" = "list") {
  const b = tinyBox();
  box = b as unknown as Node;
  root = createRoot(b);
  flushSync(() => root!.render(<ChatAttachments managerId={managerId} refresh={0} prefs={{ view, size: "medium", setView: noop, setSize: noop }} />));
}
function close() { flushSync(() => root?.unmount()); root = null; }
const reload = () => { close(); writeTab(); resetStore(); seed(readTab(me)); };
const all = (n: Node, tag: string): Node[] => [...(n.nodeName.toLowerCase() === tag ? [n] : []), ...n.childNodes.flatMap((c) => all(c, tag))];
const deletes = () => all(box, "button").filter((b) => b.getAttribute?.("aria-label") === "Delete");

async function read(items: unknown[], next: string | null = null) {
  answer = async () => Response.json({ items, next });
  draw();
  await Bun.sleep(20);
  flushSync(() => {});
  answer = out;
}

test("after a page change and after a reload the same pictures stand there with the read still out", async () => {
  await read([1, 2, 3, 4, 5, 6].map(item), "c1");
  const was = box.textContent;
  expect(was).toContain("item-1.zip");
  for (const again of [close, reload]) {
    again();
    draw();
    expect(box.textContent).toBe(was);
    expect(all(box, "li")).toHaveLength(5);
  }
});

test("the grid's first draw after a reload has the columns of the card's last width", async () => {
  await read([1, 2, 3, 4, 5, 6].map(item));
  hold("ui:pictures.width", 2000); // as measured: this DOM has no layout
  reload();
  draw("m1", "grid");
  expect(all(box, "li")).toHaveLength(5); // two rows of the narrowest grid would be 4
});

test("a restored picture cannot be deleted before the read; then it can", async () => {
  await read([item(1)]);
  reload();
  draw();
  await Bun.sleep(20); // the write mode is known
  flushSync(() => {});
  expect(deletes()).toHaveLength(1);
  expect(deletes()[0]!.getAttribute!("disabled")).not.toBeNull();
  close();
  await read([item(1)]);
  expect(deletes()[0]!.getAttribute!("disabled")).toBeNull();
});

test("the kept pictures of one chat never show in another", async () => {
  await read([item(1)]);
  close();
  draw("m2");
  expect(box.textContent).not.toContain("item-1.zip");
});

test("an empty chat is not said to be empty from memory", async () => {
  await read([]);
  expect(box.textContent).toContain("No images in this chat yet");
  reload();
  draw();
  expect(box.textContent).not.toContain("No images in this chat yet");
});

test("a read that fails after the reload says so and leaves the pictures", async () => {
  await read([item(1)]);
  reload();
  answer = async () => Response.json({ error: "broken" }, { status: 500 });
  draw();
  await Bun.sleep(20);
  flushSync(() => {});
  expect(box.textContent).toContain("item-1.zip");
  expect(box.textContent).toContain("Could not list the images");
});

test("the tab's copy has no device id and nothing that is not named; an unknown shape is not kept", async () => {
  await read([item(1)]);
  close();
  writeTab();
  const copy = boxes.get(TAB_KEY)!;
  expect(copy).toContain("item-1.zip");
  for (const secret of ["device-7f3a", "/Users/someone"]) expect(copy).not.toContain(secret);
  expect(tabData("card:pictures", { items: "x", next: null })).toBeUndefined();
  expect(tabData("card:pictures", { items: [null], next: null })).toBeUndefined();
  expect(tabData("card:pictures", { items: [{ ...item(1), by: "loopback" }], next: "c1" })).toMatchObject({ items: [{ by: "loopback" }], next: "c1" });
});
