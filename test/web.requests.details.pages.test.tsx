import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { RequestDetail, RequestRow } from "../src/tasks/requests.types.ts";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, patchRequests, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: an opened request in the card pages his messages, the decisions and the steps.

const NOW = Date.now();
const today = dayOf(NOW);
const row: RequestRow = {
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "the request", label: null, state: "working", status: "in_progress",
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
};
const name = (word: string, i: number) => `${word}-${String(i + 1).padStart(2, "0")}`;
const twelve = <T,>(of: (i: number) => T) => Array.from({ length: 12 }, (_, i) => of(i));
const detail: RequestDetail = {
  messages: twelve((i) => ({ managerId: "m1", at: NOW + i, text: name("said", i) })),
  decisions: twelve((i) => ({ act: "continue" as const, by: "owner" as const, at: NOW + i, why: name("why", i) })),
  journey: {
    requestId: 1, title: "the request", asked: "", askedAt: NOW, state: "working", done: 0, total: 12, eta: null, waiting: [], events: [], updatedAt: NOW,
    steps: twelve((i) => ({ title: name("step", i), state: "next" as const })),
  },
};

const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});

async function open(card: boolean) {
  globalThis.fetch = (async (url: string) => Response.json(url.startsWith("/api/session") ? { token: "tok" } : detail)) as unknown as typeof fetch; // test-only token
  setRequestsMode("date"); // the row is opened under its day
  takePage("/p", { days: [{ day: today, rows: [row], talks: [] }], next: null }, today);
  patchRequests("/p", { openRow: `${today}:T:1`, opened: { [today]: true } });
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<RequestsView project="/p" hidePaths readOnly scroll={card} />));
  await new Promise((r) => setTimeout(r, 20));
  flushSync(() => {});
  const shown = (word: string) => [...new Set([...box.textContent!.matchAll(new RegExp(`${word}-(\\d\\d)`, "g"))].map((m) => Number(m[1])))];
  return { box, shown };
}

test("in the card each list shows five of 12, and Next shows others", async () => {
  const p = await open(true);
  for (const word of ["said", "why", "step"]) expect(p.shown(word)).toEqual([1, 2, 3, 4, 5]);
  flushSync(() => press(p.box, "Next page")); // the first pager is that of his messages
  expect(p.shown("said")).toEqual([6, 7, 8, 9, 10]);
  expect(p.shown("why")).toEqual([1, 2, 3, 4, 5]);
});

test("in the card the steps open where the work is now, and a later read does not move him", async () => {
  const steps = detail.journey.steps;
  try {
    for (const [at, state, want] of [[7, "now", [6, 7, 8, 9, 10]], [11, "stuck", [11, 12]]] as const) {
      detail.journey.steps = steps.map((s, i) => ({ ...s, state: i === at ? state : i < at ? "done" : "next" }));
      const p = await open(true);
      expect(p.shown("step")).toEqual([...want]);
      flushSync(() => root!.unmount());
      root = null;
      resetRequests();
    }
    detail.journey.steps = steps.map((s, i) => ({ ...s, state: i < 6 ? "done" : "next" }));
    expect((await open(true)).shown("step")).toEqual([6, 7, 8, 9, 10]);
  } finally { detail.journey.steps = steps; }
});

test("in the large view everything shows, with no pager", async () => {
  const p = await open(false);
  for (const word of ["said", "why", "step"]) expect(p.shown(word)).toHaveLength(12);
  expect(p.box.textContent).not.toContain("Next page");
});
