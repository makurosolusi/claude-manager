// The Learning card (T-1774): its numbers are there on the first draw after a page change and after a reload, and Details stays
// the way he left it.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useLearningCard } from "../src/web/components/workspace.dock.learning.tsx";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const me = { viewer: "viewer-a", privacy: false };
const STATS = {
  at: "2026-12-19T12:00:00.000Z",
  owner: { captured: 4, repeats: 2, repeatsPrev: 5, activeGlobal: 1, waiting: 0 },
  lessons: { active: 12, injected: 30, hitsAfter: 2, recurRate: 0.08 },
  workers: { acc: 0.92, accPrev: 0.88, n: 25 },
  brain: { live: 61, injectedChars: 1508, budgetChars: 2600, archived: 0, merged14d: 0 },
};

const real = (["sessionStorage", "localStorage"] as const).map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const realFetch = globalThis.fetch;
const boxes = new Map<string, string>();
let answering = true;
let restore = () => {};
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  for (const [n] of real) Object.defineProperty(globalThis, n, { configurable: true, value: storage });
  globalThis.fetch = (async () => (answering ? Response.json(STATS) : new Promise<Response>(() => {}))) as unknown as typeof fetch;
});
beforeEach(() => { boxes.clear(); answering = true; readTab(me); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  globalThis.fetch = realFetch;
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { nodeName: string; childNodes: Node[]; textContent: string; open?: boolean }
let box: Node;
const Card = () => useLearningCard(true).body;
const draw = () => { const b = tinyBox(); box = b as unknown as Node; root = createRoot(b); flushSync(() => root!.render(<Card />)); };
function close() { flushSync(() => root?.unmount()); root = null; }
const reload = () => { close(); writeTab(); resetStore(); seed(readTab(me)); answering = false; };
const details = (n: Node): Node | undefined => (n.nodeName === "DETAILS" ? n : n.childNodes.map(details).find(Boolean));
/** What a press on the summary does, through the handler React keeps on the element. */
function toggle(open: boolean) {
  const el = details(box)!;
  el.open = open;
  const props = Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { onToggle?: (e: object) => void };
  flushSync(() => props.onToggle?.({ currentTarget: el }));
}
/** As the browser has it: the attribute React set. */
const isOpen = () => (details(box) as unknown as { hasAttribute(k: string): boolean }).hasAttribute("open");

test("after a page change and after a reload the same numbers stand there with the read still out", async () => {
  draw();
  await Bun.sleep(20);
  const was = box.textContent;
  expect(was).toContain("Your manager repeated 2 mistakes");
  for (const again of [close, reload]) {
    again();
    draw();
    expect(box.textContent).toBe(was);
  }
});

test("Details he opened is still open after a reload, and closed once he closed it", async () => {
  draw();
  await Bun.sleep(20);
  expect(isOpen()).toBe(false);
  toggle(true);
  reload();
  draw();
  expect(isOpen()).toBe(true);
  toggle(false);
  reload();
  draw();
  expect(isOpen()).toBe(false);
});
