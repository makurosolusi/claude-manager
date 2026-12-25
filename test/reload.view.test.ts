// The Workspace after a reload (T-1374): what was kept is drawn at once, the fresh read replaces it, and nothing is kept or
// decided that should not be. Goes the way main.tsx goes: restore, seed, render.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ViewBoot } from "../src/server/view.boot.ts";
import { resetStore, seed, whenFresh } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { call } from "../src/web/lib/managers.client.ts";
import { readManagers, rememberedManagers, seedManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { keptData } from "../src/web/lib/view.allow.ts";
import { clearView, keepView, restoreView, SAVE_DELAY_MS, type ViewStorage } from "../src/web/lib/view.store.ts";
import { emptySidebar, togglePinChat } from "../src/web/lib/workspace.sidebar.ops.ts";
import { seedSidebar, useSidebarDoc } from "../src/web/lib/workspace.sidebar.use.ts";
import { useRecents, useRoots } from "../src/web/lib/workspace.use.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only values
const SECRET = "test-only-secret-text";
const boot: ViewBoot = { v: "1.0.0", schema: 1, viewer: "viewer-a", paired: false, privacy: false };
const row = (id: string) => ({ id, cwd: "/p", title: `Title ${id}`, status: "working", pid: 7, transcriptPath: `/x/${SECRET}.jsonl`, board: { step: SECRET }, restarts: [] });
const doc = (...pins: string[]) => ({ ...emptySidebar(), pinnedChats: pins });
const root = (id: string) => ({ id, name: id.slice(1), path_display: id });

function memory(): ViewStorage & { record: unknown } {
  const s = {
    record: undefined as unknown,
    load: async () => s.record,
    save: async (r: unknown) => { s.record = structuredClone(r); },
    clear: async () => { s.record = undefined; },
  };
  return s;
}

/** Keeps `answers` as an earlier visit would, then reads them back as the next page load does. */
async function visit(answers: Record<string, unknown>, as: ViewBoot = boot, store = memory()) {
  await restoreView(as, 100, store);
  for (const [path, data] of Object.entries(answers)) keepView({ url: path, path, data, okAt: Date.now() });
  await Bun.sleep(SAVE_DELAY_MS + 100);
  return { store, entries: await restoreView(as, 100, store) };
}
const reload = (entries: Parameters<typeof seed>[0]) => seed(seedManagers(seedSidebar(entries)));

const KEPT = {
  "/api/managers": { managers: [row("m1"), row("gone")], others: [], max: 5 },
  "/api/workspace/roots": { roots: [root("/p"), root("/removed")] },
  "/api/workspace/sidebar": { doc: doc("kept"), etag: SECRET },
};

let restore = () => {};
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
const answers: Record<string, unknown> = {};
const sent: { method: string; path: string }[] = [];
const held = new Map<string, (() => void)[]>();
let holding: (path: string) => boolean = () => false;
let failing = "";
const release = (path?: string) => {
  for (const [p, waiting] of [...held]) {
    if (path && p !== path) continue;
    held.delete(p);
    for (const go of waiting) go();
  }
};

beforeAll(() => {
  restore = installTinyDom();
  (Object.getPrototypeOf(tinyBox()) as { closest?: () => null }).closest = () => null; // the header's menus look for their popover
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket; // never opens
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    sent.push({ method, path });
    if (holding(path)) await new Promise<void>((go) => held.set(path, [...(held.get(path) ?? []), go]));
    if (path === failing) return Response.json({ error: "test-only failure" }, { status: 500 });
    if (method === "POST") return Response.json({ error: "no such chat" }, { status: 404 });
    return path in answers ? Response.json(answers[path]) : new Promise<Response>(() => {}); // the rest does not matter here
  }) as typeof fetch;
});
afterEach(async () => {
  holding = () => false;
  failing = "";
  release();
  await Bun.sleep(20);
  await clearView();
  resetStore();
  sent.length = 0;
  reload([]);
});
afterAll(async () => {
  closeManagersSocket();
  resetSession();
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
  restore();
});

function render(node: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
  const at = createRoot(tinyBox());
  flushSync(() => at.render(node));
  return () => flushSync(() => at.unmount());
}

test("only names and ids are kept of the chat list and the sidebar; a paired phone keeps no chat list", async () => {
  const here = await visit(KEPT);
  const text = JSON.stringify(here.store.record);
  expect(text).not.toContain(SECRET); // board text, transcript path, etag
  expect(here.entries.map((e) => e.path).sort()).toEqual(Object.keys(KEPT).sort());
  expect(here.entries.find((e) => e.path === "/api/managers")!.data).toMatchObject({ managers: [{ id: "m1", cwd: "/p", status: "waiting", pid: null }, {}], others: [] });
  // No chat title even here: a tunnel on the dashboard's own port cannot be told from this computer.
  expect(text).not.toContain("Title m1");

  const phone = await visit(KEPT, { ...boot, paired: true });
  expect(phone.entries.map((e) => e.path).sort()).toEqual(["/api/workspace/roots", "/api/workspace/sidebar"]);
  expect(JSON.stringify(phone.store.record)).not.toContain("Title m1");
  // Kept on this computer, read by a paired device under the same key: still no chat list.
  expect((await restoreView({ ...boot, paired: true }, 100, here.store)).map((e) => e.path)).not.toContain("/api/managers");
  // Another account or device sees none of it.
  expect(await restoreView({ ...boot, viewer: "viewer-b" }, 100, here.store)).toEqual([]);
});

test("a kept answer of another shape is left out and breaks nothing", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const wrong: [string, unknown][] = [
    ["/api/managers", null], ["/api/managers", { managers: "x" }], ["/api/managers", { managers: [null] }], ["/api/managers", { managers: [{ id: 1 }] }],
    ["/api/workspace/roots", {}], ["/api/workspace/roots", { roots: [null] }], ["/api/workspace/roots", { roots: [{ id: "/p" }] }],
    ["/api/workspace/sidebar", null], ["/api/workspace/sidebar", { doc: { v: 1 } }], ["/api/workspace/sidebar", { doc: { ...doc(), pinnedChats: "x" } }],
    ["/api/workspace/sidebar", { doc: { ...doc(), groups: [null] } }],
  ];
  expect(wrong.filter(([path, data]) => keptData(path, data) !== undefined)).toEqual([]);

  const { store } = await visit({ "/api/tiers": { days: 30 } });
  const record = store.record as { entries: unknown[] };
  record.entries.push({ url: "/api/workspace/roots", path: "/api/workspace/roots", data: { roots: 1 }, okAt: Date.now() });
  // A record that names a harmless URL with another path is read by its URL.
  record.entries.push({ url: "/api/roles", path: "/api/managers", data: KEPT["/api/managers"], okAt: Date.now() });
  const entries = await restoreView(boot, 100, store);
  expect(entries.map((e) => e.path).sort()).toEqual(["/api/roles", "/api/tiers"]);
  store.record = "{broken";
  expect(await restoreView(boot, 100, store)).toEqual([]);
  warn.mockRestore();
});

test("the kept lists are drawn at once; the read removes what is gone, and a write waits for it and is the server's to refuse", async () => {
  Object.assign(answers, {
    "/api/session": { token: "test-only" },
    "/api/managers": { managers: [row("m1"), row("new")], others: [], max: 5 },
    "/api/workspace/roots": { roots: [root("/p")] },
    "/api/workspace/history": { items: [], next: null },
    "/api/workspace/sidebar": { doc: doc("now"), etag: "v2" },
  });
  reload((await visit(KEPT)).entries);
  holding = (path) => path !== "/api/session";
  const renders: ReturnType<typeof read>[] = [];
  const read = () => ({ roots: useRoots(), recents: useRecents("/p"), sidebar: useSidebarDoc() });
  const Probe = () => { renders.push(read()); return null; };
  const close = render(createElement(Probe));
  const now = () => renders.at(-1)!;

  expect(renders[0]!.roots.roots?.map((r) => r.id)).toEqual(["/p", "/removed"]);
  expect(renders[0]!.roots.fresh).toBe(false);
  expect(renders[0]!.recents.live.map((r) => r.id)).toEqual(["m1", "gone"]);
  expect(renders[0]!.recents.fresh).toBe(false);
  expect(renders[0]!.sidebar.doc.pinnedChats).toEqual(["kept"]);

  let answer = "";
  void call("POST", "/api/managers/gone/messages", { text: "hi" }).then(() => { answer = "accepted"; }, (e: Error) => { answer = e.message; });
  now().sidebar.apply(togglePinChat("pinned-early"));
  await Bun.sleep(20);
  expect(sent.filter((s) => s.method !== "GET")).toEqual([]);
  release("/api/workspace/roots");
  await Bun.sleep(30);
  expect(now().roots.roots?.map((r) => r.id)).toEqual(["/p"]);
  expect(now().roots.fresh).toBe(true);
  expect(sent.filter((s) => s.method !== "GET")).toEqual([]); // the chat list and the sidebar are still from memory

  holding = () => false;
  release();
  await Bun.sleep(50);
  expect(now().recents.live.map((r) => r.id)).toEqual(["m1", "new"]);
  expect(now().sidebar.doc.pinnedChats).toContain("now");
  expect(now().sidebar.doc.pinnedChats).not.toContain("kept");
  expect(sent.filter((s) => s.method === "POST").length).toBe(1);
  expect(answer).toContain("404");
  close();
});

test("a list read that is overtaken by a newer one never puts the older rows back", async () => {
  reload((await visit(KEPT)).entries);
  expect(rememberedManagers()?.managers.map((m) => m.id)).toEqual(["m1", "gone"]);
  const list = (id: string) => ({ managers: [row(id)], others: [], max: 5 }) as never;
  let first = (_: never) => {};
  const older = readManagers(() => new Promise((resolve) => { first = resolve; }));
  const newer = readManagers(async () => list("newer"));
  expect((await newer).managers[0]!.id).toBe("newer");
  first(list("older"));
  expect((await older).managers[0]!.id).toBe("newer");
  expect(rememberedManagers()?.managers[0]!.id).toBe("newer");
});

test("in StrictMode the sidebar's hold on writes ends with its read", async () => {
  answers["/api/workspace/sidebar"] = { doc: doc(), etag: "v2" };
  reload((await visit({ "/api/workspace/sidebar": KEPT["/api/workspace/sidebar"] })).entries);
  const Probe = () => { useSidebarDoc(); return null; };
  const close = render(createElement(StrictMode, null, createElement(Probe)));
  await Bun.sleep(30);
  const before = Date.now();
  await whenFresh(2_000);
  expect(Date.now() - before).toBeLessThan(500);
  close();
});

test("a link into a known project is drawn without waiting for the project list; an unknown one waits, and not for ever", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const stored = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown; location: { hash: string; hostname?: string; replace?: (to: string) => void } };
  const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
  Object.assign(g.location, { hostname: "localhost", replace: () => {} });
  const drawn = () => sent.some((s) => s.path.includes("chat-x"));
  const open = async (rootId: string) => {
    reload((await visit(KEPT)).entries);
    holding = (path) => path === "/api/workspace/roots";
    sent.length = 0;
    const close = render(createElement(WorkspacePage, { params: new URLSearchParams(`root=${rootId}&chat=chat-x`) }));
    await Bun.sleep(50);
    return close;
  };
  try {
    const known = await open("/p");
    expect(drawn()).toBe(true);
    known();
    release();
    await Bun.sleep(20);
    resetStore();

    const unknown = await open("/elsewhere");
    expect(drawn()).toBe(false);
    failing = "/api/workspace/roots";
    release();
    await Bun.sleep(50);
    expect(drawn()).toBe(true);
    unknown();
  } finally {
    g.localStorage = before;
    delete g.location.replace;
    warn.mockRestore();
  }
});
