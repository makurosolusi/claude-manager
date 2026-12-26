import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { RequestDetail, RequestRow } from "../src/tasks/requests.types.ts";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, patchRequests, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { installTinyDom, pressOpener, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// T-1770: an opened request shows his messages, the decisions and the steps whole; its window scrolls.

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
let unstub = () => {};
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); unstub = stubDialog(); });
afterAll(async () => { await Bun.sleep(20); unstub(); restore(); });
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});

async function open(card: boolean) {
  globalThis.fetch = (async (url: string) => Response.json(url.startsWith("/api/session") ? { token: "tok" } : detail)) as unknown as typeof fetch; // test-only token
  setRequestsMode("date"); // the row stands under its day
  takePage("/p", { days: [{ day: today, rows: [row], talks: [] }], next: null }, today);
  patchRequests("/p", { opened: { [today]: true } });
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<RequestsView project="/p" hidePaths readOnly scroll={card} />));
  flushSync(() => pressOpener(box, "the request"));
  await new Promise((r) => setTimeout(r, 20));
  flushSync(() => {});
  const shown = (word: string) => new Set([...box.textContent!.matchAll(new RegExp(`${word}-\\d\\d`, "g"))].map((m) => m[0])).size;
  return { box, shown };
}

test("his words come first, then the proof, then the rest", async () => {
  const before = detail.proofs;
  detail.proofs = { items: [{ cmProof: 1, task: 1, kind: "picture", caption: "proof-caption", after: { file: "/p/after.webp", at: NOW }, at: NOW }], total: 1 };
  try {
    const text = (await open(true)).box.textContent!;
    const at = ["said-01", "proof-caption", "why-01", "step-01"].map((word) => text.indexOf(word));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  } finally {
    detail.proofs = before;
  }
});

test("from the card and from the large view the window shows everything, with no pager", async () => {
  for (const card of [true, false]) {
    const p = await open(card);
    for (const word of ["said", "why", "step"]) expect(p.shown(word)).toBe(12);
    expect(p.box.textContent).not.toContain("Next page");
    flushSync(() => root!.unmount());
    root = null;
    resetRequests();
  }
});
