// A read that waits for the line must not pile up, write twice or swallow a message (T-2047). Everything runs on fake time,
// through the real holdingFetch.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { DevicesBody } from "../src/web/components/devices.dialog.tsx";
import { SelectionToolbar } from "../src/web/components/selection.toolbar.tsx";
import { TOASTER_ID } from "../src/web/components/toaster.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { createLine, holdingFetch } from "../src/web/lib/line.ts";
import { SELECT_SOURCE_ATTR } from "../src/web/lib/selection.filter.ts";
import { loadRun, resetUpdateStore, UPDATE_RUN_PATH, updateStore, WAIT_MS } from "../src/web/lib/update.client.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only page: the tiny one, with the events and the selection the toolbar needs
const heard = new Map<string, Set<(e: object) => void>>();
const fire = (type: string, e: object = {}) => flushSync(() => heard.get(type)?.forEach((fn) => fn(e)));
const events = {
  addEventListener: (type: string, fn: (e: object) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(fn)),
  removeEventListener: (type: string, fn: (e: object) => void) => void heard.get(type)?.delete(fn),
};
const g = globalThis as unknown as Record<string, unknown>;
const OLD = ["fetch", "getSelection", "Node", "innerWidth"].map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
const toasts = tinyBox(); // the toast region
let undo: (() => void)[] = [];

beforeAll(() => {
  const restore = installTinyDom();
  const doc = globalThis.document as unknown as Record<string, unknown>;
  const was = { addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener, getElementById: doc.getElementById };
  Object.assign(doc, events, { getElementById: (id: string) => (id === TOASTER_ID ? toasts : null) });
  undo = [() => { Object.assign(doc, was); }, restore];
  const source = { nodeType: 1, closest: (sel: string) => (sel === `[${SELECT_SOURCE_ATTR}]` ? { getAttribute: () => "preview" } : null) };
  g.Node = { ELEMENT_NODE: 1 };
  g.innerWidth = 1280;
  g.getSelection = () => ({
    isCollapsed: false, rangeCount: 1, anchorNode: source, focusNode: source, toString: () => "Ship it on Friday", removeAllRanges() {},
    getRangeAt: () => ({ getBoundingClientRect: () => ({ top: 200, bottom: 220, left: 100, width: 80 }) }),
  });
});
afterAll(() => {
  for (const [k, d] of OLD) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  undo.forEach((f) => f());
});

/** The server the page talks to: `down` cuts the line; `asked` holds every request that got through or failed, `open` the reads not answered yet. */
const server = { down: false, answer: (_path: string, _init?: RequestInit): unknown => ({}), asked: [] as string[], open: new Map<string, number>() };
let box: HTMLElement;
let root: ReturnType<typeof createRoot>;
const draw = (node: ReactNode) => flushSync(() => root.render(node));
const html = () => markupOf(box);
const later = globalThis.setImmediate; // the real one: Bun.sleep stands still on fake time
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => { later(() => r()); }); };
/** Runs the clock on, `step` at a time. */
const pass = async (ms: number, step = 1_000) => { for (let t = 0; t < ms; t += step) { jest.advanceTimersByTime(step); await settle(); } };
const count = (what: string) => server.asked.filter((a) => a === what).length;

beforeEach(() => {
  jest.useFakeTimers();
  resetSession();
  Object.assign(server, { down: false, answer: () => ({}), asked: [], open: new Map() });
  const net = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input);
    server.asked.push(`${init?.method ?? "GET"} ${path.split("?")[0]}`);
    if (server.down) throw new TypeError("Failed to fetch");
    return Response.json(path.startsWith("/api/session") ? { token: "test-only", write: true, local: true } : server.answer(path, init));
  };
  const line = createLine({ send: net, timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as never) }, now: Date.now, onReturn: () => () => {} });
  const held = holdingFetch(net, line);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const add = (n: number) => void server.open.set(url, (server.open.get(url) ?? 0) + n);
    add(1);
    return held(input, init).finally(() => add(-1));
  }) as typeof fetch;
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  root.unmount();
  await settle();
  jest.useRealTimers();
  resetUpdateStore();
  heard.clear();
});

/** A page that has its session, as any open one, with text selected. */
const pickText = async () => { void loadSession(); draw(<SelectionToolbar root="/p" />); await settle(); fire("mouseup", { target: null }); await pass(1, 1); };
const LIST = { items: [{ id: "n1", title: "Clippings" }] };
const notes = (path: string) => (path.includes("/n1") ? { note: { id: "n1", body: "old" }, etag: "1" } : LIST);

test("Save to Notes pressed three times with the line lost: busy at once, and one write when it is back", async () => {
  server.answer = notes;
  await pickText();
  server.down = true;
  press(box, "Save to Notes");
  await settle();
  const waiting = html();
  for (let i = 0; i < 2; i++) press(box, waiting.includes("Saving…") ? "Saving…" : "Save to Notes");
  await pass(20_000);
  server.down = false;
  await pass(10_000);
  expect(count("PUT /api/notes/n1")).toBe(1);
  expect(count("POST /api/notes")).toBe(0);
  for (const sign of ['aria-busy="true"', 'disabled=""', "Saving…"]) expect(waiting).toContain(sign);
});

test("Save to Notes that fails says so, and the next press saves", async () => {
  let refuse = true;
  server.answer = (path, init) => { if (refuse && init?.method === "PUT") throw new Error("disk full"); return notes(path); };
  await pickText();
  press(box, "Save to Notes");
  await pass(100, 50);
  expect(toasts.textContent).toContain("Could not save to Notes");
  expect(html()).not.toContain("aria-busy");
  refuse = false;
  press(box, "Save to Notes");
  await pass(100, 50);
  expect(count("PUT /api/notes/n1")).toBe(2);
  expect(toasts.textContent).toContain("Saved to Clippings");
});

test("an update whose dashboard stays away says it did not come back", async () => {
  server.answer = () => ({ run: { phase: "installing", from: "1.0.0", to: "2.0.0", step: "" }, openShells: 0, supervised: true });
  void loadRun();
  await settle();
  expect(updateStore().watching).toBe(true);
  server.down = true;
  await pass(WAIT_MS + 5_000);
  expect(updateStore().error).toContain("did not come back");
  expect(count(`GET ${UPDATE_RUN_PATH}`)).toBeGreaterThan(100);
}, 20_000);

const phone = { id: "d2", name: "Phone", lastSeenAt: "2026-12-27T10:00:00Z" };
const TEN_MIN = 10 * 60_000;

test("a code waiting for its device through 10 min without a line: one read waits, and the device appears after", async () => {
  let devices: object[] = [];
  server.answer = (path) => (path.includes("pair-code") ? { code: "ABCD2345", expiresAt: new Date(Date.now() + 2 * TEN_MIN).toISOString(), addresses: [{ label: "Home", url: "http://10.0.0.2:5757", ready: true }] } : { devices });
  draw(<DevicesBody canWrite />);
  await settle();
  press(box, "Add a device");
  await settle();
  expect(html()).toContain("ABCD2345");
  const before = count("GET /api/devices");
  await pass(6_000);
  expect(count("GET /api/devices") - before).toBe(3); // every 2 s, as ever
  server.down = true;
  await pass(TEN_MIN, 2_000);
  expect(server.open.get("/api/devices")).toBe(1);
  devices = [phone];
  server.down = false;
  await pass(20_000);
  expect(html()).toContain("Phone is connected.");
}, 30_000);
