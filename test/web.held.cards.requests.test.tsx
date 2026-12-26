// T-1774 2B: after a reload the requests card must not fold shut. The tab copy turns a "working" row into "next", and the card
// takes that for a list with nothing running (`still`), so the dock draws it as a closed line until the fresh read answers.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useRequestsCard } from "../src/web/components/workspace.dock.requests.tsx";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { chooseFilter } from "../src/web/lib/requests.filter.ts";
import { requestsState, resetRequests } from "../src/web/lib/requests.store.ts";
import { REQUEST_WORDS } from "../src/web/lib/requests.words.ts";
import { weightOf, type DockFacts } from "../src/web/lib/workspace.dock.rule.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const me = { viewer: "viewer-a", privacy: false };
const real = (["sessionStorage", "localStorage"] as const).map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const realFetch = globalThis.fetch;
const boxes = new Map<string, string>();
let restore = () => {};
let root: Root | null = null;

const row = { key: "T:1", id: 1, project: "p", managerId: "m", title: "Reconcile the invoices", state: "working", status: "doing", movedAt: 1, askedAt: 1, saidAt: 1, updatedAt: 1, closedAt: null, done: 0, total: 0, waiting: 0 };
const page = { days: [{ day: "2026-12-26", rows: [row], talks: [] }], openEarlier: [], hasMore: false, counts: {} };
let answering = true;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  for (const [n] of real) Object.defineProperty(globalThis, n, { configurable: true, value: storage });
  globalThis.fetch = (async () => (answering ? Response.json(page) : new Promise<Response>(() => {}))) as unknown as typeof fetch;
});
beforeEach(() => { boxes.clear(); readTab(me); });
afterEach(() => { close(); resetStore(); resetRequests(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  globalThis.fetch = realFetch;
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

let draws: DockFacts[] = [];
function Card() {
  draws.push(useRequestsCard(true, undefined, { project: "p" } as never).facts);
  return null;
}
const Body = () => useRequestsCard(true, undefined, { project: "p", hidePaths: false, readOnly: true }).body;
const draw = () => { draws = []; root = createRoot(tinyBox()); flushSync(() => root!.render(<Card />)); };
function close() { flushSync(() => root?.unmount()); root = null; }

test("the filter chip he picked on the requests card is still picked after a reload", async () => {
  answering = true;
  draw();
  await Bun.sleep(20);
  chooseFilter("p", "running");
  await Bun.sleep(20);
  expect(requestsState("p").filter).toBe("running");
  close();
  writeTab();
  resetStore();
  resetRequests(); // the module's memory ends with the page
  seed(readTab(me));
  draw();
  expect(requestsState("p").filter).toBe("running"); // on the first draw
  await Bun.sleep(20);
  expect(requestsState("p").filter).toBe("running");
});

test("before the fresh read the picked filter never says that nothing matches", async () => {
  const says = () => {
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(<Body />));
    return () => box.textContent ?? "";
  };
  answering = true;
  const before = says();
  await Bun.sleep(20);
  flushSync(() => chooseFilter("p", "running"));
  expect(before()).toContain("Reconcile the invoices");
  close();
  writeTab();
  resetStore();
  resetRequests();
  seed(readTab(me));
  answering = false;
  const after = says();
  await Bun.sleep(20);
  expect(requestsState("p").days).toHaveLength(1);
  expect(after()).not.toContain(REQUEST_WORDS().noMatch);
  expect(after()).not.toContain(REQUEST_WORDS().loading);
  expect(after()).toContain("Not checked yet"); // not an empty gap
});

test("a fresh read decides again: a card with nothing running any more is a tile, and stays one after the next reload", async () => {
  const reload = () => { close(); writeTab(); resetStore(); resetRequests(); seed(readTab(me)); draw(); };
  answering = true;
  draw();
  await Bun.sleep(20);
  row.state = "done";
  try {
    reload();
    expect(weightOf("requests", draws.at(-1)!)).toBe("block");
    await Bun.sleep(20);
    expect(weightOf("requests", draws.at(-1)!)).toBe("tile");
    answering = false;
    reload();
    expect(weightOf("requests", draws.at(-1)!)).toBe("tile");
  } finally {
    row.state = "working";
  }
});

test("the requests card keeps its full block on the first draw after a reload while a request is being worked on", async () => {
  answering = true;
  draw();
  await Bun.sleep(20);
  expect(weightOf("requests", draws.at(-1)!)).toBe("block");
  close();
  writeTab();
  resetStore();
  resetRequests();
  seed(readTab(me));
  answering = false;
  draw();
  await Bun.sleep(20);
  expect(draws.at(-1)!.content).toBe(true);
  expect(weightOf("requests", draws.at(-1)!)).toBe("block");
});
