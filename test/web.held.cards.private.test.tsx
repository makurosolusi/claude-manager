// People and Telegram (T-1774): their content is never kept, so after a reload each says "Not checked yet" instead of grey bars or
// "none", and their tiles stay as tall as they were until the fresh read landed.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { usePeopleCard } from "../src/web/components/workspace.dock.people.tsx";
import { useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { DockTile } from "../src/web/components/workspace.dock.tile.tsx";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const me = { viewer: "viewer-a", privacy: false };
const real = (["sessionStorage", "localStorage"] as const).map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const realFetch = globalThis.fetch;
const boxes = new Map<string, string>();
/** "out": nothing answers; "people": the reads of People answer, the chats do not. */
let answering: "out" | "people" = "out";
let height = 0;
let restore = () => {};
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  Object.defineProperty(Object.getPrototypeOf(tinyBox()), "offsetHeight", { configurable: true, get: () => height });
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  for (const [n] of real) Object.defineProperty(globalThis, n, { configurable: true, value: storage });
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (answering === "people" && url.startsWith("/api/peers")) return Response.json({ error: "local only", code: "local-only" }, { status: 403 });
    if (url.startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
});
beforeEach(() => { boxes.clear(); answering = "out"; readTab(me); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  delete (Object.getPrototypeOf(tinyBox()) as { offsetHeight?: number }).offsetHeight;
  globalThis.fetch = realFetch;
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { childNodes: (Node & { style: { minHeight?: string } })[]; textContent: string }
let box: Node;
function draw(node: React.ReactNode) {
  const b = tinyBox();
  box = b as unknown as Node;
  root = createRoot(b);
  flushSync(() => root!.render(node));
}
function close() { flushSync(() => root?.unmount()); root = null; }
const reload = () => { close(); writeTab(); resetStore(); seed(readTab(me)); };

function People() {
  const { unread, body } = usePeopleCard(true);
  return <><p>{`unread=${unread}`}</p>{body}</>;
}
function Telegram() {
  const { unread, body } = useTelegramCard(true);
  return <><p>{`unread=${unread}`}</p>{body}</>;
}

test("until a read landed People and Telegram say so, not that there is nobody or that something loads", () => {
  for (const Card of [People, Telegram]) {
    draw(<Card />);
    expect(box.textContent).toContain("unread=Not checked yet");
    expect(box.textContent.match(/Not checked yet/g)).toHaveLength(2);
    expect(box.textContent).not.toMatch(/Loading|No people/);
    close();
  }
});

test("People never says there is nobody while the chats are not read", async () => {
  answering = "people";
  draw(<People />);
  await Bun.sleep(20);
  flushSync(() => {});
  expect(box.textContent).not.toContain("No people yet");
  expect(box.textContent).toContain("Not checked yet");
});

const tile = (pending: boolean) => <DockTile id="people" title="People" open={false} wide={false} onToggle={() => {}} pending={pending}>x</DockTile>;
const slot = () => box.childNodes[0]!.style.minHeight;

test("a tile is as tall as it was until the fresh read landed", () => {
  height = 120;
  draw(tile(false));
  expect(slot()).toBeFalsy();
  reload();
  height = 0;
  draw(tile(true));
  expect(slot()).toBe("120px");
  flushSync(() => root!.render(tile(false)));
  expect(slot()).toBeFalsy();
});

test("a tile never seen before holds no height", () => {
  height = 0;
  draw(tile(true));
  expect(slot()).toBeFalsy();
});
