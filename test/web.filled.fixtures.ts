// What test/web.filled.test.tsx draws from: one small answer for every read, and a server that answers, holds or fails.
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import type { DockCardId } from "../src/web/lib/workspace.layout.ts";

// test-only values
const AT = "2026-12-26T10:00:00.000Z";
const manager = { id: "m1", cwd: "/p", title: "Shop", name: "Shop", status: "waiting", pid: null, agent: "claude", createdAt: AT, restarts: [], transcriptPath: null };
const LATER = new Date(Date.now() + 5 * 60 * 60_000).toISOString();

export const ANSWERS: Record<string, unknown> = {
  "/api/managers": { managers: [manager], others: [], max: 5 },
  "/api/approvals": { items: [], requests: [] },
  "/api/policy/requests": { items: [], requests: [] },
  "/api/needs": { at: Date.parse(AT), count: 1, later: 0, closed: [], partial: [], items: [{ key: "k1", keys: ["k1"], kind: "question", at: Date.parse(AT), managerId: "m1", taskId: 1, title: "Which bank?", tone: "warning", canSnooze: true }] },
  "/api/reminders": { items: [{ id: "r1", text: "Call the bank", due: LATER, scope: "global", author: "owner", status: "open", createdAt: AT, updatedAt: AT }], due: 0, counts: { open: 1, done: 0, all: 1 } },
  "/api/jobs": { items: [] },
  "/api/since": { view: { span: { from: Date.parse(AT) - 3_600_000, to: Date.parse(AT) }, finished: { count: 1, items: [{ taskId: 7, title: "Ship the shop", project: "p" }] }, stuck: { count: 0, items: [] }, newNeeds: 0, cost: null } },
  "/api/learning": {
    at: AT, owner: { captured: 41, repeats: 1, repeatsPrev: 2, activeGlobal: 3, waiting: 0 }, lessons: { active: 4, injected: 5, hitsAfter: null, recurRate: null },
    workers: { acc: 0.9, accPrev: 0.8, n: 10 }, brain: { live: 6, injectedChars: null, budgetChars: null, archived: 0, merged14d: 0 },
  },
  "/api/notes": { items: [{ id: "n1", project: "-p", path: "n1.md", title: "Buy milk", tags: [], pinned: false, template: "blank", created: AT, updated: AT }], total: 1 },
  "/api/browser/sessions": { sessions: [], seen: [] },
  "/api/browser/video": { site: null },
  "/api/tasks": { items: [], total: 0 },
  "/api/tasks/requests": { items: [], days: [], open: 0 },
  "/api/peers": { me: { deviceId: "d1", tag: "d1", name: "This Mac", hidden: [], projects: [] }, contacts: [], invites: [], linking: [] },
  "/api/peers/threads": { threads: [], items: [] },
  "/api/peers/review": { items: [] },
  "/api/people-chat": { threads: [], people: [], items: [] },
  "/api/telegram/messages": { linked: true, messages: [], queued: [] },
  "/api/habits": { suggestion: null },
  "/api/habits/saver": { saver: null },
  "/api/claude/connections/meter": {
    entry: { id: "c1", name: "Work proxy", kind: "token", baseUrl: "https://proxy.example.com", health: { status: "ok" }, connected: true, lastOk: null, lastError: null, usedBy: { host: true, managers: [], workers: [] } },
    inUse: true, told: "quota", quota: { used: 2, limit: 10, left: 8, usedPct: 20, at: AT, perHour: null, emptyAt: null }, central: {},
  },
  "/api/machine/now": {
    system: { platform: "darwin", cpus: 8, load: [1, 1, 1], cpuPct: 12, mem: { totalBytes: 100, availableBytes: 60, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 }, disks: [], sampledAt: AT, errors: [] },
    helpers: { fit: 4, most: 4, limit: "most", here: 0, elsewhere: 0, held: null }, top: null,
  },
};

/** What a filled card says, so one that turns empty without a waiting sign fails too. */
export const SAYS: Partial<Record<DockCardId, string>> = { needs: "Which bank?", connection: "Work proxy", since: "1 finished", work: "Pay", coming: "Call the bank", notes: "Buy milk" };

export const dockData = (): DockData => {
  const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
  return {
    run: { managerId: "m1", speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
    session: { model: "test-model", usedPct: 38, costUsd: 0.42 },
    board: { managerId: "m1", at: AT, now: [], steps: [{ id: "T-1", text: "Pay", state: "review" }], debt: [], card: null },
    root: "/p",
    onOpenBoard: () => {},
  };
};

export type Server = "answers" | "holds" | "fails";
export const server: { mode: Server; asked: Set<string> } = { mode: "answers", asked: new Set() };

export const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const { pathname } = new URL(String(input), "http://localhost");
  if ((init?.method ?? "GET") === "GET") server.asked.add(pathname);
  if (pathname === "/api/session") return Response.json({ token: "test-only", write: true });
  if (server.mode === "holds") return new Promise<Response>(() => {});
  if (server.mode === "fails") throw new TypeError("Failed to fetch");
  return pathname in ANSWERS ? Response.json(ANSWERS[pathname]) : Response.json({ error: "not in this test" }, { status: 404 });
}) as unknown as typeof fetch;

/** Drawn from what the chat page or the open window gives, not from a read of the card: not in the frame. */
export const GIVEN: readonly DockCardId[] = ["video", "files"];

/** Shown again after 30 minutes with every read held open; the same after a reload; with every read failing. */
export type Again = "return" | "reload" | "down";

/** Cards that still empty or wait when shown again. These lists may only shrink.
 *  `needs` is never held as current; after a reload `connection`, `machine`, `people` and `telegram` are never kept (view.tab.allow.ts). */
const NEVER_HELD: DockCardId[] = ["needs"];
export const STILL_EMPTY: Record<Again, DockCardId[]> = { return: NEVER_HELD, reload: ["needs", "connection", "machine", "people", "telegram"], down: NEVER_HELD };
