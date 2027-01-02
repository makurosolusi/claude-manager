import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { RailVerdict } from "../src/web/components/central.today.tsx";
import { SmartHead } from "../src/web/components/smart.sections.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { forgetReads } from "../src/web/lib/api.client.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { dayOf, resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { DOCK_HIDDEN_KEY } from "../src/web/lib/workspace.dock.order.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1824: what "Needs you" lists beside a chat has its buttons there only.

const NOW = Date.now();
const SEE = "Waiting for you, see above";
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const data: DockData = {
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: null, onOpenBoard: () => {}, root: "/p",
};
const request = (n: number, over: Partial<RequestRow> = {}): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `item-${n}`, label: null, state: "waiting", status: "in_progress",
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 1, unverified: false, checked: false, last: null, ...over,
});
const need = (task: number): NeedItem => ({ key: `task:${task}`, keys: [`task:${task}`], kind: "question", at: NOW, managerId: "m1", taskId: task, title: `need-${task}`, tone: "warning", status: "in_progress", canSnooze: false });

const store = new Map<string, string>();
const g = globalThis as unknown as { localStorage?: unknown; fetch: typeof fetch };
const real = { storage: g.localStorage, fetch: g.fetch };
let restore = () => {};
let root: Root | null = null;
let stop = () => {};
beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  restore = installTinyDom();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
});
afterAll(async () => { await Bun.sleep(20); g.localStorage = real.storage; restore(); });
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  stop();
  closeManagersSocket();
  await Bun.sleep(20); // React's own scheduled work needs the page
  g.fetch = real.fetch;
  store.clear();
  resetRequests();
  forgetReads();
});

/** The dock with requests 5 (parked on step 76), 80 (its own task listed) and, when asked, 9 (not listed). */
async function mount(rows: RequestRow[], node: ReactNode = createElement(ChatDock, { docked: true, ...data })) {
  forgetReads();
  g.fetch = (() => new Promise(() => {})) as unknown as typeof fetch; // the stores below are all there is to read
  const view: NeedsView = { at: NOW, count: 2, items: [need(76), need(80)], partial: [], later: 0, closed: [] };
  stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
    fetch: async () => view, readOnly: () => false,
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
  });
  await new Promise((r) => setImmediate(r));
  takePage("/p", { days: [{ day: dayOf(NOW), rows, talks: [] }], next: null }, dayOf(NOW));
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(node));
  await Bun.sleep(30);
  return box;
}

/** The markup of one request's row. */
const rowOf = (box: HTMLElement, n: number) => markupOf(box).split(`data-row="T:${n}"`)[1]!.split("data-row=")[0]!;
const parked = request(5, { step: { id: 76, status: "in_progress" } });

test("listed through its step or its own task: no buttons, a link; not listed keeps the buttons", async () => {
  const box = await mount([parked, request(80), request(9, { step: { id: 99, status: "in_progress" } })]);
  for (const n of [5, 80]) {
    expect(rowOf(box, n)).toContain(SEE);
    expect(rowOf(box, n)).not.toContain("It&#x27;s done");
    expect(rowOf(box, n)).not.toContain("It's done");
  }
  expect(rowOf(box, 9)).not.toContain(SEE);
  expect(rowOf(box, 9)).toContain("done");
});

test("with the Needs you card hidden the buttons stay, unless the rail lists it", async () => {
  store.set(DOCK_HIDDEN_KEY, "needs");
  const hidden = await mount([parked]);
  expect(rowOf(hidden, 5)).not.toContain(SEE);
  expect(rowOf(hidden, 5)).toContain("done");
  flushSync(() => root!.render(createElement(RailVerdict.Provider, { value: true }, createElement(ChatDock, { docked: true, ...data }))));
  await Bun.sleep(30);
  expect(rowOf(hidden, 5)).toContain(SEE);
});

test("the requests page and the expanded view keep their buttons", async () => {
  const box = await mount([parked], createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false }));
  expect(rowOf(box, 5)).not.toContain(SEE);
  expect(rowOf(box, 5)).toContain("done");
});

test("the link brings the listed row into view and rings it", async () => {
  const box = await mount([parked]);
  const asked: string[] = [];
  const rung: string[] = [];
  let focused = false;
  const target = { tagName: "LI", tabIndex: -1, parentElement: null, dataset: {}, dispatchEvent: () => true, scrollIntoView() {}, hasAttribute: () => false, focus: () => { focused = true; }, classList: { add: (...c: string[]) => rung.push(...c), remove() {} } };
  const doc = document as unknown as { querySelector: (s: string) => unknown };
  const old = doc.querySelector;
  doc.querySelector = (s) => (asked.push(s), target);
  try {
    flushSync(() => press(box, SEE));
  } finally {
    doc.querySelector = old;
  }
  expect(asked[0]).toBe('[data-spot="need-row:task:76"]');
  expect(focused).toBe(true);
  expect(rung).toContain("ring-2");
});

test("a bar needs two segments to be drawn", async () => {
  const head = (running: number) => createElement(SmartHead<string>, {
    label: "Filter", moreLabel: "More", active: null, onPick: () => {}, more: [],
    shown: [{ key: "needs", label: "Needs you", count: 2, tone: "warning", Icon: () => null }, { key: "running", label: "Working", count: running, tone: "info", Icon: () => null }] as never,
  });
  const box = await mount([], head(0));
  expect(markupOf(box)).not.toContain("h-1 ");
  expect(box.textContent).toContain("Needs you 2");
  flushSync(() => root!.render(head(1)));
  expect(markupOf(box)).toContain("h-1 ");
});
