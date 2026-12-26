// T-1774: the server is away for a moment (it restarts at every install): the chat page recovers by itself and says what is true.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { SidebarDoc } from "../src/server/workspace.sidebar.types.ts";
import { nowCard } from "../src/web/components/workspace.dock.now.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { emptySidebar, togglePin } from "../src/web/lib/workspace.sidebar.ops.ts";
import { seedSidebar, useSidebarDoc } from "../src/web/lib/workspace.sidebar.use.ts";
import { dockData } from "./web.filled.fixtures.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const realFetch = globalThis.fetch;
const server = { down: true, doc: emptySidebar(), puts: [] as SidebarDoc[], failPut: false, gets: 0 };
let restore = () => {};
let quiet: { mockRestore(): void };
let listeners: Record<string, (() => void)[]> = {};
let leave = () => {};

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(globalThis.location, { hostname: "localhost" });
  window.addEventListener = ((type: string, fn: () => void) => void (listeners[type] ??= []).push(fn)) as typeof window.addEventListener;
  window.removeEventListener = ((type: string, fn: () => void) => { listeners[type] = (listeners[type] ?? []).filter((x) => x !== fn); }) as typeof window.removeEventListener;
  quiet = spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => {
  Object.assign(server, { down: true, doc: { ...emptySidebar(), pins: ["/stored"] }, puts: [], failPut: false, gets: 0 });
  listeners = {};
  seedSidebar([]);
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" });
    if (init?.method === "PUT") {
      if (server.failPut) return Response.json({ error: "disk full" }, { status: 500 });
      server.doc = JSON.parse(init.body as string) as SidebarDoc;
      server.puts.push(server.doc);
    } else server.gets++;
    if (server.down) return Response.json({ error: "The host is not running" }, { status: 503 });
    return Response.json({ doc: server.doc, etag: "1" });
  }) as unknown as typeof fetch;
});
afterEach(() => { leave(); leave = () => {}; });
afterAll(async () => {
  globalThis.fetch = realFetch;
  resetSession();
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  quiet.mockRestore();
  seedSidebar([]);
  restore();
});

const settle = () => Bun.sleep(30);
/** The page regains focus. */
const focus = async () => { for (const fn of listeners.focus ?? []) fn(); await settle(); };
function mount() {
  let last!: ReturnType<typeof useSidebarDoc>;
  const Probe = () => { last = useSidebarDoc(); return null; };
  const root = createRoot(tinyBox());
  flushSync(() => root.render(createElement(Probe)));
  leave = () => flushSync(() => root.unmount());
  return () => last;
}
const kept = () => seedSidebar([{ path: "/api/workspace/sidebar", data: { doc: { ...emptySidebar(), pins: ["/held"] } } } as never]);

test("a failed first load is said, tried again on focus, and the note goes when it answers", async () => {
  const now = mount();
  await settle();
  expect(now().error).toContain("Could not load your project groups");
  server.down = false;
  await focus();
  expect(now().error).toBeNull();
  expect(now().doc.pins).toEqual(["/stored"]);
});

test("it is tried again by itself, without a focus, and not after unmount", async () => {
  const now = mount();
  await settle();
  server.down = false;
  await Bun.sleep(2_100);
  expect(now().error).toBeNull();
  expect(now().doc.pins).toEqual(["/stored"]);
  leave();
  server.down = true;
  server.gets = 0;
  seedSidebar([]); // no document from before
  const gone = mount();
  await settle();
  expect(gone().error).not.toBeNull();
  leave();
  leave = () => {};
  expect(listeners.focus ?? []).toEqual([]);
  await Bun.sleep(2_100);
  expect(server.gets).toBe(1);
}, 10_000);

test("with an old document on screen the note waits for the second failure", async () => {
  kept();
  const now = mount();
  await settle();
  expect(now().error).toBeNull();
  expect(now().doc.pins).toEqual(["/held"]);
  await focus();
  expect(now().error).toContain("Could not reload your project groups");
  server.down = false;
  await focus();
  expect(now().error).toBeNull();
});

test("a note closed by hand stays closed while the same outage lasts", async () => {
  const now = mount();
  await settle();
  flushSync(() => now().clearError());
  await focus();
  expect(now().error).toBeNull();
});

test("a failed save's note is not cleared by a read that succeeds", async () => {
  const now = mount();
  await settle();
  server.down = false;
  server.failPut = true;
  now().apply(togglePin("/p/api"));
  await settle();
  expect(now().error).toContain("Could not save the sidebar change");
  await focus();
  expect(now().error).toContain("Could not save the sidebar change");
});

test("an edit made while unread keeps the held rows and is saved on the stored document", async () => {
  kept();
  const now = mount();
  await settle();
  now().apply(togglePin("/p/api"));
  await settle();
  expect(now().doc.pins).toEqual(["/held", "/p/api"]);
  expect(server.puts).toEqual([]);
  server.down = false;
  now().apply(togglePin("/p/web"));
  await settle();
  expect(server.puts).toEqual([]); // both wait behind the retry of the first
  for (const fn of listeners.online ?? []) fn(); // the network is back: no need to sit out the wait
  await settle();
  expect(server.doc.pins).toEqual(["/stored", "/p/api", "/p/web"]);
  expect(now().doc.pins).toEqual(["/stored", "/p/api", "/p/web"]);
  expect(now().error).toBeNull();
});

test("Working now says it could not check after a failed read, and not checked while it waits", () => {
  const data = dockData();
  const team = { team: { id: "d1", name: "Build" }, bots: [{ name: "builder", state: "idle" }], managerId: "m1", workers: null, readOnly: false } as never;
  const run = { ...data.run, live: false, bots: [], unread: true };
  const draw = (readFailed: boolean) => {
    const card = nowCard({ ...run, readFailed }, { ...(team as object), readFailed } as never);
    return `${card.meta}\n${renderToStaticMarkup(<>{card.body}</>).replaceAll("&#x27;", "'")}`;
  };
  expect(draw(false)).toContain("Not checked yet");
  expect(draw(false)).not.toContain("Couldn't check");
  expect(draw(true)).toContain("Couldn't check");
  expect(draw(true)).not.toContain("Not checked yet");
});
