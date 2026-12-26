// T-1774: the first draw waits only so long for the page's code, and a kept copy that breaks the page costs one retry, not the page.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { peek, resetStore } from "../src/web/lib/api.store.ts";
import { fill, firstDraw } from "../src/web/lib/first.draw.ts";
import { useViewClear } from "../src/web/lib/view.clear.use.ts";
import { readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { useSidebarDoc } from "../src/web/lib/workspace.sidebar.use.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const me = { viewer: "viewer-a", privacy: false };
const boxes: Record<string, Map<string, string>> = { sessionStorage: new Map(), localStorage: new Map() };
const names = [...Object.keys(boxes), "reportError", "fetch"];
const old = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
const put = (k: string, value: unknown) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
let restore = () => {};
let root: Root | undefined;
const reported: string[] = [];

beforeAll(() => {
  restore = installTinyDom();
  for (const [k, map] of Object.entries(boxes)) put(k, { getItem: (n: string) => map.get(n) ?? null, setItem: (n: string, v: string) => void map.set(n, v), removeItem: (n: string) => void map.delete(n) });
  put("reportError", (err: Error) => reported.push(err.message));
  put("fetch", () => new Promise(() => {}));
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = undefined;
  reported.length = 0;
  for (const map of Object.values(boxes)) map.clear();
  await Bun.sleep(5);
  resetStore();
  fill([]);
});
afterAll(async () => {
  await Bun.sleep(20);
  for (const [k, d] of old) if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as Record<string, unknown>)[k];
  restore();
});

const never = new Promise<never>(() => {});
const okAt = Date.now();
const sidebar = { ...emptySidebar(), groups: [{ id: "g1", name: "Kept group", roots: [] }] };
const copy = () => [
  { url: "/api/roles", path: "/api/roles", data: { bad: true }, okAt },
  { url: "/api/workspace/sidebar", path: "/api/workspace/sidebar", data: { doc: sidebar }, okAt },
];

test("it is drawn once the page's code is there, and after the longest wait without it", async () => {
  const box = tinyBox();
  let come!: () => void;
  const drawn = firstDraw({ box, page: <p>page</p>, code: new Promise<void>((r) => { come = r; }), maxMs: 60_000, copied: false });
  await Bun.sleep(20);
  expect(box.textContent).toBe("");
  come();
  root = await drawn;
  await Bun.sleep(20);
  expect(box.textContent).toBe("page");
  flushSync(() => root!.unmount());

  const at = Date.now();
  root = await firstDraw({ box: tinyBox(), page: <p>page</p>, code: never, maxMs: 50, copied: false });
  expect(Date.now() - at).toBeGreaterThanOrEqual(45);
  expect(Date.now() - at).toBeLessThan(1_000);
});

test("a copy that breaks the page, in a list or in the sidebar, is thrown away and the page drawn without it", async () => {
  function Page() {
    const { doc } = useSidebarDoc();
    if (peek("/api/roles") || doc.groups.length) throw new Error("test-only crash");
    return <p>page</p>;
  }
  readTab(me);
  fill(copy());
  writeTab();
  expect(boxes.sessionStorage!.has(TAB_KEY)).toBe(true);
  const box = tinyBox();
  root = await firstDraw({ box, page: <Page />, code: Promise.resolve(), maxMs: 50, copied: true });
  await Bun.sleep(50);
  expect(box.textContent).toBe("page");
  expect(reported).toEqual(["test-only crash"]);
  expect(boxes.sessionStorage!.has(TAB_KEY)).toBe(false);
});

test("a page that breaks by itself is tried once more with a copy and not at all without one", async () => {
  function Broken(): never { throw new Error("test-only crash"); }
  for (const [copied, tries] of [[true, 2], [false, 1]] as const) {
    reported.length = 0;
    const own = await firstDraw({ box: tinyBox(), page: <Broken />, code: Promise.resolve(), maxMs: 50, copied });
    await Bun.sleep(50);
    expect([copied, reported.length]).toEqual([copied, tries]);
    flushSync(() => own.unmount());
  }
});

test("privacy mode seen on, or this device removed, forgets the copy and keeps no new one", async () => {
  let revoke = () => {};
  const socket = { on: (type: string, fn: () => void) => { if (type === "revoked") revoke = fn; return () => {}; } } as never;
  function Shell({ privacy }: { privacy: boolean }) { useViewClear(socket, privacy); return null; }
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const end of [() => flushSync(() => root!.render(<Shell privacy />)), () => revoke()]) {
      readTab({ ...me });
      fill(copy());
      root = createRoot(tinyBox());
      flushSync(() => root!.render(<Shell privacy={false} />));
      writeTab();
      expect(boxes.sessionStorage!.has(TAB_KEY)).toBe(true);
      end();
      expect(boxes.sessionStorage!.has(TAB_KEY)).toBe(false);
      writeTab();
      expect(boxes.sessionStorage!.has(TAB_KEY)).toBe(false);
      flushSync(() => root!.unmount());
      boxes.localStorage!.clear();
    }
  } finally { warn.mockRestore(); }
});
