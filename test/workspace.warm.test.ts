// Coming back to a page (F3, docs/plans/fast-dashboard.md): the lists read before are there in the first render.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { useManagerRows } from "../src/web/lib/managers.list.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { emptySidebar, togglePinChat } from "../src/web/lib/workspace.sidebar.ops.ts";
import { useProjectFacts, useSidebarDoc } from "../src/web/lib/workspace.sidebar.use.ts";
import { rememberChat, rememberRoot, readLastChat } from "../src/web/lib/workspace.restore.ts";
import { workspaceHref } from "../src/web/components/workspace.rail.tsx";
import { useRecents, useRoots } from "../src/web/lib/workspace.use.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const stored = { ...emptySidebar(), pinnedChats: ["kept"] };
const answers: Record<string, unknown> = {
  "/api/session": { token: "test-only" },
  "/api/managers": { managers: [{ id: "m1", status: "waiting", cwd: "/p" }], others: [] },
  "/api/workspace/roots": { roots: [{ id: "p", name: "Shop" }] },
  "/api/workspace/history": { items: [{ sessionId: "s1", title: "Old chat", lastTs: null, agent: "claude" }], next: null },
  "/api/workspace/sidebar": { doc: stored, etag: "v1" },
  "/api/workspace/git": { chips: { p: null } },
  "/api/projects": { items: [{ project: "p", cost_usd: 2, last_ts: "2026-12-01T00:00:00.000Z" }] },
};

let restore = () => {};
const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
const sent: { method: string; path: string; body?: string }[] = [];
let silent = false;
const waiting: (() => void)[] = [];

beforeAll(() => {
  restore = installTinyDom();
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket; // never opens
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost").pathname;
    const method = init?.method ?? "GET";
    sent.push({ method, path, body: init?.body as string | undefined });
    if (silent && path !== "/api/session") await new Promise<void>((go) => waiting.push(go));
    return path in answers ? Response.json(answers[path]) : new Promise<Response>(() => {}); // the rest of the page does not matter here
  }) as typeof fetch;
});
afterAll(async () => {
  closeManagersSocket();
  resetStore();
  resetSession();
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
  restore();
});

function mount() {
  const renders: ReturnType<typeof read>[] = [];
  const read = () => ({ rows: useManagerRows(), roots: useRoots(), recents: useRecents("/p"), sidebar: useSidebarDoc(), facts: useProjectFacts() });
  const Probe = () => { renders.push(read()); return null; };
  const root = createRoot(tinyBox());
  flushSync(() => root.render(createElement(Probe)));
  return { renders, now: () => renders.at(-1)!, unmount: () => flushSync(() => root.unmount()) };
}

test("a second mount shows the lists at once, and an edit waits for the real read of the sidebar", async () => {
  const one = mount();
  await Bun.sleep(30);
  expect(one.now().recents.loaded).toBe(true);
  one.unmount();
  await Bun.sleep(10); // past the store's release of the last listener

  silent = true;
  sent.length = 0;
  const two = mount();
  const first = two.renders[0]!;
  expect(first.rows?.map((r) => r.id)).toEqual(["m1"]);
  expect(first.roots.roots?.map((r) => r.id)).toEqual(["p"]);
  expect(first.recents.live.map((r) => r.id)).toEqual(["m1"]);
  expect(first.recents.past.map((r) => r.sessionId)).toEqual(["s1"]);
  expect(first.recents.loaded).toBe(true);
  expect(first.sidebar.doc.pinnedChats).toEqual(["kept"]);
  expect(first.sidebar.loaded).toBe(false);
  expect(first.facts).toMatchObject({ cost: { p: 2 }, known: true });

  two.now().sidebar.apply(togglePinChat("new"));
  await Bun.sleep(20);
  expect(sent.filter((s) => s.method === "PUT")).toEqual([]);
  expect(two.now().sidebar.doc.pinnedChats).toEqual(["kept"]);

  silent = false;
  for (const go of waiting.splice(0)) go();
  await Bun.sleep(30);
  const puts = sent.filter((s) => s.method === "PUT");
  expect(puts.length).toBe(1);
  expect(JSON.parse(puts[0]!.body!).pinnedChats).toEqual(["kept", "new"]);
  two.unmount();
});

test("a chat missing from the list in memory is neither reopened nor forgotten before this visit's read; a known one opens at once", async () => {
  const kept = new Map<string, string>();
  const replaced: string[] = [];
  const g = globalThis as unknown as { localStorage?: unknown; location: { hash: string; replace?: (to: string) => void } };
  const before = g.localStorage;
  (Object.getPrototypeOf(tinyBox()) as { closest?: () => null }).closest = () => null; // the header's menus look for their popover
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  Object.assign(g.location, { hostname: "localhost", replace: (to: string) => void replaced.push(to) });
  const open = (query: string) => {
    const root = createRoot(tinyBox());
    flushSync(() => root.render(createElement(WorkspacePage, { params: new URLSearchParams(query) })));
    return () => flushSync(() => root.unmount());
  };
  const answer = async () => {
    silent = false;
    for (const go of waiting.splice(0)) go();
    await Bun.sleep(30);
  };
  const row = (id: string) => ({ id, status: "waiting", cwd: "/p" });
  try {
    answers["/api/workspace/roots"] = { roots: [{ id: "/p", name: "Shop" }] };
    const warm = mount(); // memory: m1 only
    await Bun.sleep(30);
    warm.unmount();
    rememberRoot("/p");

    // The chat "other" was opened elsewhere since.
    answers["/api/managers"] = { managers: [row("m1"), row("other")], others: [] };
    silent = true;
    sent.length = 0;
    rememberChat("/p", "other");
    const bare = open("");
    await Bun.sleep(20);
    expect(readLastChat("/p")).toBe("other");
    expect(replaced).toEqual([]);
    await answer();
    expect(readLastChat("/p")).toBe("other");
    expect(new Set(replaced)).toEqual(new Set([workspaceHref("/p", "other")])); // this stub does not navigate, so it may be asked twice
    bare();

    // Known from memory: opened while the server still says nothing.
    silent = true;
    replaced.length = 0;
    const known = open("");
    await Bun.sleep(20);
    expect(new Set(replaced)).toEqual(new Set([workspaceHref("/p", "other")]));
    known();
    await answer();

    // A link that asks to reopen a chat the memory does not have.
    answers["/api/managers"] = { managers: [row("m1"), row("other"), row("late")], others: [] };
    silent = true;
    sent.length = 0;
    const linked = open("root=/p&chat=late&reopen=1");
    await Bun.sleep(20);
    await answer();
    expect(sent.filter((s) => s.path === "/api/sessions/late")).toEqual([]);
    linked();
  } finally {
    g.localStorage = before;
    delete g.location.replace;
  }
});
