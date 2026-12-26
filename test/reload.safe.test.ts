// What makes the Workspace after a reload safe (T-1374): nothing is sent into another project, a clear reaches every tab, a
// failed read is never taken for a fresh one, and what is kept is the newest answer.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ViewBoot } from "../src/server/view.boot.ts";
import { awaitRead, resetStore, seed } from "../src/web/lib/api.store.ts";
import { fileOp, saveText } from "../src/web/lib/workspace.files.ts";
import { useRecents } from "../src/web/lib/workspace.use.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { forgetManagers, seedManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { clearView, DB_NAME, keepView, restoreView, SAVE_DELAY_MS, type ViewStorage } from "../src/web/lib/view.store.ts";
import { seedSidebar } from "../src/web/lib/workspace.sidebar.use.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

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
async function page(hash: string, kept: Record<string, unknown>, box = tinyBox()) {
  const store = memory();
  await restoreView(boot, 100, store);
  for (const [path, data] of Object.entries(kept)) keepView({ url: path, path, data, okAt: Date.now() });
  await saved();
  seed(seedManagers(seedSidebar(await restoreView(boot, 100, store))));
  sent.length = 0;
  const at = createRoot(box);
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

const row = (id: string) => ({ id, cwd: "/p", status: "waiting", restarts: [] });
const chatList = (...ids: string[]) => ({ managers: ids.map(row), others: [], max: 5 });
const HISTORY = { items: [], next: null };

test("a failed read of the chat list is shown, is not fresh and is not waited for; a later good one is fresh", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  failing.add("/api/managers");
  answers["/api/workspace/history"] = HISTORY;
  let now!: ReturnType<typeof useRecents>;
  const Probe = () => { now = useRecents("/p"); return null; };
  const at = createRoot(tinyBox());
  flushSync(() => at.render(createElement(Probe)));
  await Bun.sleep(50);
  expect([now.fresh, now.loaded, now.failure?.message.includes("test-only failure")]).toEqual([false, true, true]);
  failing.clear();
  answers["/api/managers"] = chatList("m1");
  now.reload();
  await Bun.sleep(50);
  expect([now.fresh, now.failure, now.live.map((m) => m.id)]).toEqual([true, undefined, ["m1"]]);
  flushSync(() => at.unmount());
  warn.mockRestore();
});

test("one failed read of a chat list already held shows no strip, two in a row do", () => inPage(async () => {
  const strip = "Could not refresh the chat list";
  const kept = { "/api/workspace/roots": { roots: [root("/p")] }, "/api/managers": chatList("m1") };
  failing.add("/api/managers");
  const box = tinyBox();
  let close = await page("root=/p", kept, box);
  expect(box.textContent).not.toContain(strip);
  close();
  resetStore();
  // With no list at all, the first failure is shown.
  forgetManagers();
  seed(seedManagers([]));
  close = await page("root=/p", { "/api/workspace/roots": kept["/api/workspace/roots"] }, box);
  expect(box.textContent).toContain(strip);
  close();
  resetStore();

  seed(seedManagers([{ url: "/api/managers", path: "/api/managers", data: chatList("m1") }]));
  answers["/api/workspace/history"] = HISTORY;
  let now!: ReturnType<typeof useRecents>;
  const Probe = () => { now = useRecents("/p"); return null; };
  const at = createRoot(tinyBox());
  const next = async () => { now.reload(); await Bun.sleep(50); };
  flushSync(() => at.render(createElement(Probe)));
  await Bun.sleep(50);
  expect(now.outage).toBeUndefined();
  await next();
  expect(now.outage?.message).toContain("test-only failure");
  failing.clear();
  answers["/api/managers"] = chatList("m1");
  await next();
  failing.add("/api/managers");
  await next();
  expect([now.outage, !!now.failure]).toEqual([undefined, true]);
  flushSync(() => at.unmount());
}));

test("a link to a project that is not there says so instead of another project's new chat", () => inPage(async (stored) => {
  stored.set("cm-workspace-last-chat:/p", "m1");
  const kept = { "/api/workspace/roots": { roots: [root("/p")] } };
  answers["/api/workspace/roots"] = kept["/api/workspace/roots"];
  const box = tinyBox();
  const close = await page("root=/gone", kept, box);
  expect(composing()).toBe(false);
  expect(box.textContent).toContain("This project is not available");
  expect(box.textContent).toContain("Open p");
  expect(stored.get("cm-workspace-last-chat:/p")).toBe("m1");
  close();
}));

test("Retry after a failed read keeps the linked chat on screen", () => inPage(async () => {
  failing.add("/api/workspace/roots");
  failing.add("/api/managers/m1");
  const box = tinyBox();
  const close = await page("root=/new&chat=m1", { "/api/workspace/roots": { roots: [root("/p")] } }, box);
  expect(box.textContent).toContain("Something went wrong");
  failing.delete("/api/workspace/roots"); // the retried read hangs
  press(box, "Retry");
  await Bun.sleep(50);
  expect(box.textContent).toContain("Something went wrong");
  close();
}));

test("a bare Workspace shows no box to type in until it is settled where he lands", () => inPage(async (stored, went) => {
  stored.set("cm-workspace-last-root", "/p");
  stored.set("cm-workspace-last-chat:/p", "m1");
  const kept = { "/api/workspace/roots": { roots: [root("/p")] }, "/api/managers": chatList("m1") };
  // The kept lists know the last project and its last chat: it lands there before this visit's reads.
  let close = await page("", kept);
  expect([composing(), went]).toEqual([false, ["#/workspace?root=%2Fp&chat=m1"]]);
  close();
  resetStore();
  went.length = 0;
  // The kept list lacks the last chat: it may be new, so that waits for the read.
  close = await page("", { ...kept, "/api/managers": chatList() });
  expect([composing(), went]).toEqual([false, []]);
  close();
  resetStore();
  // The kept list lacks the last project: another one does not stand in for it.
  stored.set("cm-workspace-last-root", "/new");
  close = await page("", kept);
  expect([composing(), went]).toEqual([false, []]);
  close();
  resetStore();
  // The read failed: it lands on the kept chat instead of waiting for ever.
  failing.add("/api/workspace/roots");
  close = await page("", kept);
  expect(went.at(-1)).toContain("chat=m1");
  expect(composing()).toBe(false);
  close();
}));

test("a write of the files funnel waits for kept data to be read, a closing page's does not", async () => {
  answers["/api/session"] = { token: "test-only" };
  answers["/api/workspace/files/ops"] = { path: "a", tracked: false };
  answers["/api/workspace/files/text"] = { path: "a", etag: "e", size: 1, tracked: false };
  const read = awaitRead(); // a kept answer on screen, still unread
  const posted = () => sent.filter((s) => s.method !== "GET").map((s) => s.method);
  const waiting = fileOp("/p", { op: "mkdir", path: "a" });
  await saveText("/p", "a", "x", "e", { keepalive: true });
  expect(posted()).toEqual(["PUT"]);
  read();
  await waiting;
  expect(posted()).toEqual(["PUT", "POST"]);
});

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
