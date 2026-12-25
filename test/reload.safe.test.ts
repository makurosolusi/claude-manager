// What makes the Workspace after a reload safe (T-1374): nothing is sent into another project, a clear reaches every tab, a
// failed read is never taken for a fresh one, and what is kept is the newest answer.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ViewBoot } from "../src/server/view.boot.ts";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { forgetManagers, seedManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { clearView, DB_NAME, keepView, restoreView, SAVE_DELAY_MS, type ViewStorage } from "../src/web/lib/view.store.ts";
import { seedSidebar } from "../src/web/lib/workspace.sidebar.use.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only values
const boot: ViewBoot = { v: "1.0.0", schema: 1, viewer: "viewer-a", paired: false, privacy: false };
const root = (id: string) => ({ id, name: id.slice(1), path_display: id });
const tiers = () => ({ url: "/api/tiers", path: "/api/tiers", data: { days: 30 }, okAt: Date.now() });
const saved = () => Bun.sleep(SAVE_DELAY_MS + 100);

function memory(): ViewStorage & { record: unknown } {
  const s = {
    record: undefined as unknown,
    load: async () => s.record,
    save: async (r: unknown) => { s.record = structuredClone(r); },
    clear: async () => { s.record = undefined; },
  };
  return s;
}

let restore = () => {};
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
const answers: Record<string, unknown> = {};
const sent: { method: string; path: string }[] = [];
const failing = new Set<string>();

beforeAll(() => {
  restore = installTinyDom();
  (Object.getPrototypeOf(tinyBox()) as { closest?: () => null }).closest = () => null; // the header's menus look for their popover
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket; // never opens
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost").pathname;
    sent.push({ method: init?.method ?? "GET", path });
    if (failing.has(path)) return Response.json({ error: "test-only failure" }, { status: 500 });
    return path in answers ? Response.json(answers[path]) : new Promise<Response>(() => {}); // the rest does not matter here
  }) as typeof fetch;
});
afterEach(async () => {
  failing.clear();
  for (const k of Object.keys(answers)) delete answers[k];
  forgetManagers();
  await clearView();
  resetStore();
  sent.length = 0;
  seed(seedManagers(seedSidebar([])));
});
afterAll(async () => {
  closeManagersSocket();
  resetSession();
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
  restore();
});

/** An IndexedDB of one table, enough for view.store.ts: requests answer in order, then the transaction completes. */
function fakeIndexedDb(rows: Map<string, unknown>) {
  const transaction = () => {
    const queued: (() => void)[] = [];
    const request = (run: () => unknown) => {
      const r: { result?: unknown; onsuccess?: () => void } = {};
      queued.push(() => { r.result = run(); r.onsuccess?.(); });
      return r;
    };
    const tx: { oncomplete?: () => void; objectStore: () => object } = {
      objectStore: () => ({
        get: (k: string) => request(() => rows.get(k)),
        put: (v: unknown, k: string) => request(() => void rows.set(k, v)),
        delete: (k: string) => request(() => void rows.delete(k)),
      }),
    };
    queueMicrotask(() => { while (queued.length) queued.shift()!(); tx.oncomplete?.(); });
    return tx;
  };
  return { open: () => {
    const open: { result: object; onsuccess?: () => void } = { result: { transaction, close() {} } };
    queueMicrotask(() => open.onsuccess?.());
    return open;
  } };
}

test("a clear reaches the other tabs, and a save one had under way does not survive it", async () => {
  const rows = new Map<string, unknown>();
  const g = globalThis as { indexedDB?: unknown };
  const before = g.indexedDB;
  g.indexedDB = fakeIndexedDb(rows);
  const other = new BroadcastChannel(DB_NAME);
  const heard: unknown[] = [];
  other.addEventListener("message", (e) => heard.push((e as MessageEvent).data));
  try {
    // The control: this tab's save lands.
    await restoreView(boot, 100);
    keepView(tiers());
    await saved();
    expect(rows.has("last")).toBe(true);

    // Another tab cleared, and its message has not arrived: the store itself refuses.
    rows.delete("last");
    rows.set("cleared", Date.now() + 1);
    keepView(tiers());
    await saved();
    expect(rows.has("last")).toBe(false);

    // Its message: this tab stops keeping.
    rows.delete("cleared");
    await restoreView(boot, 100);
    keepView(tiers());
    other.postMessage("clear");
    await saved();
    keepView(tiers());
    await saved();
    expect(rows.has("last")).toBe(false);

    await clearView();
    await Bun.sleep(20);
    expect(heard).toEqual(["clear"]);
  } finally {
    other.close();
    await clearView();
    g.indexedDB = before;
  }
});

/** The page at `hash` after a reload that kept `kept`, as main.tsx draws it; returns how to close it. */
async function page(hash: string, kept: Record<string, unknown>) {
  const store = memory();
  await restoreView(boot, 100, store);
  for (const [path, data] of Object.entries(kept)) keepView({ url: path, path, data, okAt: Date.now() });
  await saved();
  seed(seedManagers(seedSidebar(await restoreView(boot, 100, store))));
  sent.length = 0;
  const at = createRoot(tinyBox());
  flushSync(() => at.render(createElement(WorkspacePage, { params: new URLSearchParams(hash) })));
  await Bun.sleep(80);
  return () => flushSync(() => at.unmount());
}

/** localStorage, location.replace and console.warn for one page test. */
async function inPage(run: (stored: Map<string, string>, went: string[]) => Promise<void>) {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const stored = new Map<string, string>();
  const went: string[] = [];
  const g = globalThis as unknown as { localStorage?: unknown; location: { hostname?: string; replace?: (to: string) => void } };
  const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
  Object.assign(g.location, { hostname: "localhost", replace: (to: string) => void went.push(to) });
  try {
    await run(stored, went);
  } finally {
    g.localStorage = before;
    delete g.location.replace;
    warn.mockRestore();
  }
}

/** The new-chat screen reads the project's commands or drafts only once it is drawn: its team roster is the sign. */
const composing = () => sent.some((s) => s.path === "/api/divisions");

test("a link to a project the kept list lacks waits for the read, and after a failed read takes nothing", () => inPage(async () => {
  const kept = { "/api/workspace/roots": { roots: [root("/p")] } };
  let close = await page("root=/new", kept);
  expect(composing()).toBe(false);
  close();
  resetStore();
  failing.add("/api/workspace/roots");
  close = await page("root=/new", kept);
  expect(composing()).toBe(false);
  close();
  resetStore();
  // The control: the listed project does get its new-chat screen.
  close = await page("root=/p", kept);
  expect(composing()).toBe(true);
  close();
}));
