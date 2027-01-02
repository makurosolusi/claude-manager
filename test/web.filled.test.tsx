// The guard of docs/plans/chat-keeps.md: what was filled never turns empty again, on a return, a reload, or with the host down.
// Here for the dock's cards; the pages join it with step 3.
import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import { peek, resetStore, seed } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { DOCK_CARD_IDS } from "../src/web/lib/workspace.layout.ts";
import { dayOf, resetRequests } from "../src/web/lib/requests.store.ts";
import { ANSWERS, dockData, fakeFetch, GIVEN, SAYS, server, STILL_EMPTY, type Again } from "./web.filled.fixtures.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["fetch", "WebSocket", "IntersectionObserver", "sessionStorage", "localStorage"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};
let restore = () => {};
let quiet: { mockRestore(): void };
beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  restore = installTinyDom();
  Object.assign(globalThis.location, { hostname: "localhost" });
  put("fetch", fakeFetch);
  put("WebSocket", class { readyState = 0; send() {} close() {} });
  put("IntersectionObserver", class { observe() {} disconnect() {} });
  put("sessionStorage", memory());
  put("localStorage", memory());
  quiet = spyOn(console, "warn").mockImplementation(() => {}); // the failing server is meant
});
afterAll(async () => {
  setSystemTime();
  dropTab();
  resetStore();
  closeManagersSocket();
  resetSession();
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  quiet.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { childNodes: Node[]; textContent: string; getAttribute?(k: string): string | null }
const WAITING = /\b(Loading|Checking|Updating|Memuat|Memeriksa|Memperbarui)\b/;
const isWaiting = (n: Node): boolean => {
  const classes = n.getAttribute?.("class") ?? "";
  return (/animate-pulse/.test(classes) && /\bbg-muted\b/.test(classes)) || n.getAttribute?.("aria-busy") === "true" || (!n.childNodes.length && WAITING.test(n.textContent)) || n.childNodes.some(isWaiting);
};
/** The cards on screen, by id: what they say and whether they wait. */
function cardsOf(box: Node): Map<string, { text: string; waits: boolean }> {
  const found = new Map<string, { text: string; waits: boolean }>();
  const walk = (n: Node) => {
    const id = n.getAttribute?.("data-widget") ?? /^dock-(.+)$/.exec(n.getAttribute?.("id") ?? "")?.[1];
    if (id) found.set(id, { text: n.textContent, waits: isWaiting(n) });
    n.childNodes.forEach(walk);
  };
  walk(box);
  return found;
}

/** Draws the dock and looks at its first draw, and again after the reads had their time. */
async function look() {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(<ChatDock docked {...dockData()} />));
  const first = cardsOf(box as unknown as Node);
  await Bun.sleep(150);
  const settled = cardsOf(box as unknown as Node);
  return { first, settled, leave: async () => { flushSync(() => root.unmount()); await Bun.sleep(20); } };
}

const AGAIN: Record<Again, () => void> = {
  return: () => { server.mode = "holds"; },
  reload: () => { server.mode = "holds"; writeTab(); resetStore(); seed(readTab({ viewer: "a", privacy: false })); },
  down: () => { server.mode = "fails"; },
};

test("a card that was filled is filled on its first draw again", async () => {
  const kinds = Object.keys(AGAIN) as Again[];
  const empty: Record<string, string[]> = {};
  for (const kind of kinds) {
    resetStore();
    readTab({ viewer: "a", privacy: false });
    server.mode = "answers";
    const before = await look();
    // The frame itself: every card is in it, read, and says what it was given.
    expect(DOCK_CARD_IDS.filter((id) => !GIVEN.includes(id) && (!before.settled.has(id) || before.settled.get(id)!.waits))).toEqual([]);
    expect(Object.entries(SAYS).filter(([id, says]) => !before.settled.get(id)?.text.includes(says))).toEqual([]);
    await before.leave();

    setSystemTime(new Date(Date.now() + 30 * 60_000));
    AGAIN[kind]();
    const again = await look();
    const lost = (id: string, now: typeof again.first) => !now.has(id) || now.get(id)!.waits || !now.get(id)!.text.includes(SAYS[id as keyof typeof SAYS] ?? "");
    empty[kind] = DOCK_CARD_IDS.filter((id) => !GIVEN.includes(id) && (lost(id, again.first) || lost(id, again.settled)));
    await again.leave();
    setSystemTime();
  }
  expect(empty).toEqual(STILL_EMPTY as never); // a card you fixed leaves the list; none may join it
}, 15_000);

/** The cards that are open on screen, by DOM id. */
const openCards = (n: Node): string[] => [...((n as Node & { open?: boolean }).open || (n.getAttribute?.("open") ?? null) !== null ? [n.getAttribute!("id")!] : []), ...n.childNodes.flatMap(openCards)];

test("the cards open before a reload are open on the first draw after it, with every read still out", async () => {
  const asked = ANSWERS["/api/tasks/requests"];
  const at = Date.now();
  const row = { key: "T:1", id: 1, project: "p", managerId: "m1", title: "Reconcile the invoices", state: "working", status: "doing", movedAt: at, askedAt: at, saidAt: at, updatedAt: at, closedAt: null, done: 0, total: 0, waiting: 0 };
  ANSWERS["/api/tasks/requests"] = { days: [{ day: dayOf(at), rows: [row], talks: [] }], openEarlier: [], next: null };
  // The chat's own plan is empty: only the requests keep My requests open.
  const draw = () => {
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(<ChatDock docked {...dockData()} board={null} />));
    return { open: () => openCards(box as unknown as Node), leave: () => flushSync(() => root.unmount()) };
  };
  try {
    resetStore();
    resetRequests();
    server.mode = "answers";
    const before = draw();
    await Bun.sleep(150);
    const was = before.open();
    expect(was).toContain("dock-requests");
    before.leave();
    AGAIN.reload();
    resetRequests();
    const after = draw();
    // Needs you is never kept (STILL_EMPTY).
    const kept = was.filter((id) => id !== "dock-needs");
    expect(after.open()).toEqual(kept);
    await Bun.sleep(150);
    expect(after.open()).toEqual(kept);
    after.leave();
  } finally {
    ANSWERS["/api/tasks/requests"] = asked;
    resetRequests();
  }
});

test("what a page read is drawn from the tab's copy at once after a reload", () => {
  readTab({ viewer: "a", privacy: false });
  seed([{ url: "/api/tasks?all=1", path: "/api/tasks", data: { items: [{ id: "T-1" }] }, okAt: Date.now() }]);
  AGAIN.reload();
  expect(peek("/api/tasks?all=1")).toMatchObject({ data: { items: [{ id: "T-1" }] }, restored: true });
});

test("every path the dock reads has a decision in view.tab.allow.ts", () => {
  expect(server.asked.size).toBeGreaterThan(10);
  expect([...server.asked].filter((path) => ruleOf(path) === undefined)).toEqual([]);
});
