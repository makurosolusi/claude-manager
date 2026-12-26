// The guard of docs/plans/chat-keeps.md for whole pages: what was filled is filled on the first draw of a return, of a
// reload and with the host down (test/web.filled.test.tsx does the same for the dock's cards).
import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { WorkOverviewPage } from "../src/web/components/work.overview.page.tsx";
import { WORK_SAY } from "../src/web/components/work.overview.page.words.ts";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, resetRequests } from "../src/web/lib/requests.store.ts";
import { REQUEST_WORDS } from "../src/web/lib/requests.words.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { ruleOf } from "../src/web/lib/view.tab.allow.ts";
import { dropTab, readTab, writeTab } from "../src/web/lib/view.tab.ts";
import { RequestsPage } from "../src/web/pages/requests.page.tsx";
import { TasksPage } from "../src/web/pages/tasks.page.tsx";
import { ANSWERS, fakeFetch, server, type Again } from "./web.filled.fixtures.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["fetch", "WebSocket", "IntersectionObserver", "sessionStorage", "localStorage"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};

const at = Date.now();
const task = { id: 4, title: "Reconcile the invoices", status: "todo", priority: 2, cwd: "/p", kind: "task", managerId: null, assigneeName: null, createdAt: at, updatedAt: at, tokens: null };
const counts = { backlog: 0, todo: 1, in_progress: 0, blocked: 0, review: 0, done: 0, cancelled: 0 };
const PAGE_ANSWERS: Record<string, unknown> = {
  "/api/tasks": { items: [task], next: null, counts },
  "/api/tasks/inbox": { items: [] },
  "/api/tasks/analytics": { roles: [], tasks: [] },
};
const request = { key: "T:1", id: 1, project: "p", managerId: "m1", title: "Send the quarterly report", state: "working", status: "doing", movedAt: at, askedAt: at, saidAt: at, updatedAt: at, closedAt: null, done: 0, total: 0, waiting: 0 };
PAGE_ANSWERS["/api/tasks/requests"] = { days: [{ day: dayOf(at), rows: [request], talks: [] }], openEarlier: [], next: null };
const working = { id: "m1", cwd: "/p", title: "Shop", name: "Ledger keeper", status: "waiting", pid: null, agent: "claude", createdAt: new Date(at).toISOString(), restarts: [], transcriptPath: null, board: { line: "", step: "T-1", done: 1, total: 2, stalled: true, debt: 0, card: null } };
PAGE_ANSWERS["/api/managers"] = { managers: [working], others: [], max: 5 };
const asked = Object.fromEntries(Object.keys(PAGE_ANSWERS).map((k) => [k, ANSWERS[k]]));

let restore = () => {};
let quiet: { mockRestore(): void };
beforeAll(() => {
  restore = installTinyDom();
  Object.assign(globalThis.location, { hostname: "localhost" });
  put("fetch", fakeFetch);
  put("WebSocket", class { readyState = 0; send() {} close() {} });
  put("IntersectionObserver", class { observe() {} disconnect() {} });
  put("sessionStorage", memory());
  put("localStorage", memory());
  Object.assign(ANSWERS, PAGE_ANSWERS);
  quiet = spyOn(console, "warn").mockImplementation(() => {}); // the failing server is meant
});
afterAll(async () => {
  setSystemTime();
  dropTab();
  resetStore();
  closeManagersSocket();
  resetSession();
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  Object.assign(ANSWERS, asked);
  server.mode = "answers";
  quiet.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { childNodes: Node[]; textContent: string; getAttribute?(k: string): string | null }
const WAITING = /\b(Loading|Memuat)\b/;
const isWaiting = (n: Node): boolean => {
  const classes = n.getAttribute?.("class") ?? "";
  return (/animate-pulse/.test(classes) && /\bbg-muted\b/.test(classes)) || (!n.childNodes.length && WAITING.test(n.textContent)) || n.childNodes.some(isWaiting);
};

/** The labelled parts of the page; `off`: it, or a part around it, is disabled. */
const labels = (n: Node, off = false): { label: string; off: boolean }[] => {
  const dead = off || (n.getAttribute?.("disabled") ?? null) !== null || (n as Node & { disabled?: boolean }).disabled === true;
  const label = n.getAttribute?.("aria-label");
  return [...(label ? [{ label, off: dead }] : []), ...n.childNodes.flatMap((c) => labels(c, dead))];
};

const AGAIN: Record<Again, () => void> = {
  return: () => { server.mode = "holds"; },
  reload: () => { server.mode = "holds"; writeTab(); resetStore(); resetRequests(); seed(readTab({ viewer: "a", privacy: false })); },
  down: () => { server.mode = "fails"; },
};

/** Draws the page and takes its first draw, and again after the reads had their time. */
async function look(page: ReactNode) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(page));
  const see = () => ({ text: (box as unknown as Node).textContent, waits: isWaiting(box as unknown as Node), labels: labels(box as unknown as Node) });
  const first = see();
  await Bun.sleep(150);
  return { first, settled: see(), leave: async () => { flushSync(() => root.unmount()); await Bun.sleep(20); } };
}

const PAGES: { name: string; page: () => ReactNode; says: string }[] = [
  { name: "tasks", page: () => <TasksPage params={new URLSearchParams("mode=list")} />, says: task.title },
  { name: "requests", page: () => <RequestsPage />, says: request.title },
  { name: "work overview", page: () => <WorkOverviewPage />, says: working.name },
];

test("work overview: a reload does not say whether a manager is stalled until it is read again", async () => {
  const { stalledBadge, unchecked } = WORK_SAY();
  resetStore();
  readTab({ viewer: "a", privacy: false });
  server.mode = "answers";
  const before = await look(<WorkOverviewPage />);
  expect(before.settled.text).toContain(stalledBadge);
  await before.leave();

  AGAIN.return();
  const back = await look(<WorkOverviewPage />);
  expect(back.first.text).toContain(stalledBadge);
  await back.leave();

  AGAIN.reload();
  const again = await look(<WorkOverviewPage />);
  expect(again.first.text).toContain(unchecked);
  expect(again.first.text).not.toContain(stalledBadge);
  await again.leave();

  server.mode = "answers";
  const read = await look(<WorkOverviewPage />);
  expect(read.settled.text).toContain(stalledBadge);
  expect(read.settled.text).not.toContain(unchecked);
  await read.leave();
});

for (const { name, page, says } of PAGES) {
  test(`${name}: filled on the first draw of a return, a reload and with the host down`, async () => {
    for (const kind of Object.keys(AGAIN) as Again[]) {
      resetStore();
      resetRequests();
      readTab({ viewer: "a", privacy: false });
      server.mode = "answers";
      const before = await look(page());
      expect(before.settled.text).toContain(says);
      await before.leave();

      setSystemTime(new Date(Date.now() + 30 * 60_000));
      AGAIN[kind]();
      const again = await look(page());
      for (const shot of [again.first, again.settled]) {
        expect({ kind, text: shot.text.includes(says), waits: shot.waits }).toEqual({ kind, text: true, waits: false });
      }
      await again.leave();
      setSystemTime();
    }
  }, 15_000);
}

test("requests: the buttons of a row from before a reload stay in place, disabled, until it is read again", async () => {
  const more = REQUEST_WORDS().moreFor(request.title);
  resetStore();
  resetRequests();
  readTab({ viewer: "a", privacy: false });
  server.mode = "answers";
  const before = await look(<RequestsPage />);
  expect(before.settled.labels).toContainEqual({ label: more, off: false });
  await before.leave();

  AGAIN.reload();
  const again = await look(<RequestsPage />);
  expect(again.settled.text).toContain(request.title);
  for (const shot of [again.first, again.settled]) expect(shot.labels).toContainEqual({ label: more, off: true });
  await again.leave();

  server.mode = "answers";
  const read = await look(<RequestsPage />);
  expect(read.settled.labels).toContainEqual({ label: more, off: false });
  await read.leave();
});

test("every path these pages read has a decision in view.tab.allow.ts", () => {
  expect(server.asked.has("/api/tasks")).toBe(true);
  expect([...server.asked].filter((path) => ruleOf(path) === undefined)).toEqual([]);
});
