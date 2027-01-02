// T-1774: after a reload the Overview has the same cards open on its first draw, however late the reads are and also when they fail.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Board } from "../src/board/board.types.ts";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import { hold, resetStore, seed } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetRequests } from "../src/web/lib/requests.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { writeCollapsed } from "../src/web/lib/workspace.layout.ts";
import type { ActiveBot } from "../src/web/lib/workspace.turn.ts";
import { ANSWERS, dockData, fakeFetch, server } from "./web.filled.fixtures.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["fetch", "WebSocket", "IntersectionObserver", "sessionStorage", "localStorage"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};

/** Every read waits here until the test lets it answer. */
let gate = Promise.withResolvers<void>();
let down = false;
const lateFetch = async (input: string, init?: RequestInit) => {
  await gate.promise;
  return down && !String(input).includes("/api/session") ? Response.json({ error: "busy" }, { status: 503 }) : fakeFetch(input, init);
};
let restore = () => {};
let quiet: { mockRestore(): void };
let leave = () => {};
beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  restore = installTinyDom();
  Object.assign(globalThis.location, { hostname: "localhost" });
  put("fetch", lateFetch);
  put("WebSocket", class { readyState = 0; send() {} close() {} });
  put("IntersectionObserver", class { observe() {} disconnect() {} });
  quiet = spyOn(console, "warn").mockImplementation(() => {}); // the failing server is meant
});
beforeEach(() => {
  put("sessionStorage", memory());
  put("localStorage", memory());
  resetStore();
  resetRequests();
  readTab({ viewer: "a", privacy: false });
  server.mode = "answers";
  down = false;
  gate = Promise.withResolvers();
  gate.resolve();
});
afterEach(async () => {
  leave();
  gate.resolve(); // no read stays open for the next test
  await Bun.sleep(30);
});
afterAll(async () => {
  dropTab();
  resetStore();
  resetRequests();
  closeManagersSocket();
  resetSession();
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  quiet.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

// test-only fixtures
const board = (steps: Board["steps"]): Board => ({ ...dockData().board!, now: [], steps });
const PLAN = board([{ id: "T-1", text: "Pay the rent", state: "next" }, { id: "T-2", text: "Paint the wall", state: "doing", owner: "builder" }, { id: "T-3", text: "Read the meter", state: "review" }]);
const BOT: ActiveBot = { taskId: "w1", name: "builder", nickname: "Fixy", step: "Editing files", since: new Date().toISOString(), task: "Paint the wall" };
/** What the chat page gives: its board and its helpers, null while they are not read. */
interface Given { board: Board | null; bots: ActiveBot[] | null }
const BEFORE: Given = { board: PLAN, bots: [BOT] };
const UNREAD: Given = { board: null, bots: null };

interface Node { childNodes: Node[]; textContent: string; open?: boolean; getAttribute?(k: string): string | null }
const find = (n: Node, id: string): Node | undefined => (n.getAttribute?.("data-widget") === id ? n : n.childNodes.map((c) => find(c, id)).find(Boolean));
const opens = (n: Node): string[] => [...((n.open || (n.getAttribute?.("open") ?? null) !== null) && n.getAttribute?.("id") ? [n.getAttribute("id")!] : []), ...n.childNodes.flatMap(opens)];
/** How many badges and faces move as if work ran. */
const moving = (n: Node): number => (n.getAttribute?.("data-motion") === "work" ? 1 : 0) + n.childNodes.reduce((sum, c) => sum + moving(c), 0);

function draw(first: Given) {
  const box = tinyBox();
  const root = createRoot(box);
  const give = ({ board, bots }: Given) => {
    const data = dockData();
    flushSync(() => root.render(<ChatDock docked {...data} board={board} run={{ ...data.run, managerId: "m1", bots: bots ?? [], unread: bots === null }} />));
  };
  leave = () => { flushSync(() => root.unmount()); leave = () => {}; };
  give(first);
  // Needs you is never kept over a reload (view.tab.allow.ts).
  return { give, open: () => opens(box as unknown as Node).filter((id) => id !== "dock-needs"), card: (id: string) => find(box as unknown as Node, id)! };
}

/** What was open before; then the page is loaded again with every read out until `gate` opens. */
async function reloadAfter(given: Given = BEFORE): Promise<string[]> {
  const before = draw(given);
  await Bun.sleep(100);
  const was = before.open();
  leave();
  await Bun.sleep(20);
  gate = Promise.withResolvers();
  writeTab();
  resetStore();
  resetRequests();
  seed(readTab({ viewer: "a", privacy: false }));
  return was;
}

test("Tasks stays open with its rows, and claims nothing as running, until the board is read", async () => {
  const was = await reloadAfter();
  expect(was).toContain("dock-work");
  const after = draw(UNREAD);
  expect(after.open()).toContain("dock-work");
  for (const row of ["Pay the rent", "Paint the wall", "Read the meter"]) expect(after.card("work").textContent).toContain(row);
  expect(after.card("work").textContent).not.toMatch(/Running|working on it|in progress/);
  expect(moving(after.card("work"))).toBe(0);
  gate.resolve();
  await Bun.sleep(100);
  // The other reads are in, the board is not.
  expect(after.open()).toContain("dock-work");
  after.give(BEFORE);
  expect(after.card("work").textContent).toContain("Running");
  expect(moving(after.card("work"))).toBeGreaterThan(0);
});

test("Working now stays open and says it was not checked", async () => {
  const was = await reloadAfter();
  expect(was).toContain("dock-now");
  const after = draw(UNREAD);
  expect(after.open()).toEqual(was);
  expect(after.card("now").textContent).toContain("Not checked yet");
  expect(after.card("now").textContent).not.toMatch(/Fixy|Nobody is working/);
  after.give({ ...BEFORE, board: null });
  expect(after.open()).toContain("dock-now");
  expect(after.card("now").textContent).toContain("Fixy");
});

test("a fresh read that finds nothing folds the cards", async () => {
  await reloadAfter();
  const after = draw(UNREAD);
  gate.resolve();
  await Bun.sleep(100);
  after.give({ board: board([]), bots: [] });
  expect(after.open()).not.toContain("dock-now");
  expect(after.open()).not.toContain("dock-work");
  await Bun.sleep(20);
  leave();
  // And it is remembered: the next visit does not open them again.
  const next = draw(UNREAD);
  expect(next.open()).not.toContain("dock-now");
  expect(next.open()).not.toContain("dock-work");
});

test("what was closed before the reload, by hand or by itself, stays closed", async () => {
  await reloadAfter({ board: board([]), bots: [] });
  const quiet = draw(UNREAD);
  expect(quiet.open()).not.toContain("dock-now");
  expect(quiet.open()).not.toContain("dock-work");
  leave();
  gate.resolve();
  writeCollapsed(["now", "work", "requests"]);
  await reloadAfter();
  const byHand = draw(UNREAD);
  expect(byHand.open()).not.toContain("dock-now");
  expect(byHand.open()).not.toContain("dock-work");
});

test("the chosen filter chip comes back with the card", async () => {
  hold("ui:work.filter?k=m1", "next");
  await reloadAfter();
  const after = draw(UNREAD);
  expect(after.card("work").textContent).toContain("Pay the rent");
  expect(after.card("work").textContent).not.toContain("Read the meter");
});

test("with every read failing after the reload the rows stay, with their age", async () => {
  await reloadAfter();
  down = true;
  gate.resolve();
  const after = draw(UNREAD);
  await Bun.sleep(150);
  expect(after.open()).toContain("dock-work");
  expect(after.open()).toContain("dock-now");
  expect(after.card("work").textContent).toContain("Pay the rent");
  expect(after.card("work").textContent).toContain("Couldn't check tasks. This may be old.");
  expect(after.card("work").textContent).toContain("just now");
});
