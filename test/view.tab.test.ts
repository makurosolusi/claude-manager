// The copy of this tab (docs/plans/chat-keeps.md, 2A): what outlives a reload, for whom, how long, and what never does.
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { SECRET_PATHS } from "../src/server/api.gzip.ts";
import { VIEW_DB } from "../src/server/view.boot.ts";
import { hold, NEVER_OLD, peek, resetStore, seed } from "../src/web/lib/api.store.ts";
import type { ChatMessage } from "../src/web/lib/managers.model.ts";
import { clearView, restoreView } from "../src/web/lib/view.store.ts";
import { CHAT_ROWS, keptChat, NEVER, ruleOf, tabData, type HeldChat } from "../src/web/lib/view.tab.allow.ts";
import { CLEARED_KEY, dropTab, noteTab, readTab, TAB_ENTRY_BYTES, TAB_KEY, TAB_MAX_AGE_MS, TAB_TOTAL_BYTES, writeTab } from "../src/web/lib/view.tab.ts";

// test-only values
const SECRET = "test-only-secret-text";
const me = { viewer: "viewer-a", privacy: false };
const boot = { ...me, v: "1.0.0", schema: 1, paired: true };

const boxes = { sessionStorage: new Map<string, string>(), localStorage: new Map<string, string>() };
/** Bytes the tab store takes; over it, it throws as a browser does. */
let room = Infinity;
const real = (["sessionStorage", "localStorage"] as const).map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, d: PropertyDescriptor) => Object.defineProperty(globalThis, name, { configurable: true, ...d });
beforeEach(() => {
  room = Infinity;
  for (const [name, map] of Object.entries(boxes)) {
    map.clear();
    put(name, { value: {
      getItem: (k: string) => map.get(k) ?? null, removeItem: (k: string) => void map.delete(k),
      setItem: (k: string, v: string) => { if (v.length > room) throw new Error("QuotaExceededError"); map.set(k, v); },
    } });
  }
  readTab(me);
});
afterEach(() => { resetStore(); dropTab(); });
afterAll(() => { for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n]; });

const stored = () => JSON.parse(boxes.sessionStorage.get(TAB_KEY) ?? "null");
const edit = (change: object) => boxes.sessionStorage.set(TAB_KEY, JSON.stringify({ ...stored(), ...change }));
const give = (url: string, data: unknown, okAt = Date.now()) => { seed([{ url, path: url.split("?", 1)[0]!, data, okAt }]); };
/** Leaves the page and loads it again; what the new page starts with, by URL. */
const reload = (as = me) => { writeTab(); resetStore(); return Object.fromEntries(readTab(as).map((e) => [e.url, e.data])); };

test("what the page held is there after a reload, also for a paired device; the name is the one the pair page removes", async () => {
  expect(TAB_KEY).toBe(VIEW_DB);
  await restoreView(boot, 50); // a paired viewer, as main.tsx starts
  readTab(boot);
  give("/api/tasks?view=board", { items: [{ id: "T-1", title: "Pay" }] });
  hold("chat:m1", { rows: [{ id: "u1", role: "user", text: "hi", toolIds: [] }] } satisfies HeldChat);
  noteTab("/api/managers", { managers: [{ id: "m1", cwd: "/p", title: "Shop", status: "working" }], others: [], max: 5 }, Date.now());
  const back = reload();
  expect(back["/api/tasks?view=board"]).toEqual({ items: [{ id: "T-1", title: "Pay" }] });
  expect(back["cm:chat:m1"]).toMatchObject({ rows: [{ id: "u1", text: "hi" }] });
  expect(back["/api/managers"]).toMatchObject({ managers: [{ id: "m1", title: "Shop", status: "waiting" }] });
  // And the page after that one, though nothing was read again in between.
  expect(Object.keys(reload())).toContain("/api/managers");

  await clearView(); // unpaired, or privacy mode turned on
  expect(stored()).toBeNull();
  give("/api/roles", {});
  writeTab();
  expect(stored()).toBeNull();
});

test("another viewer, copy version, privacy mode, a clear elsewhere, or 24 hours end it; the app's version does not", () => {
  const start = () => { readTab(me); give("/api/roles", { a: 1 }); writeTab(); resetStore(); };
  start();
  expect(readTab({ ...boot, v: "9.9.9", schema: 99 } as never)).toHaveLength(1);
  const ends: [string, () => unknown][] = [
    ["viewer", () => readTab({ ...me, viewer: "viewer-b" })],
    ["version", () => { edit({ v: 0 }); return readTab(me); }],
    ["privacy", () => readTab({ ...me, privacy: true })],
    ["cleared", () => { boxes.localStorage.set(CLEARED_KEY, String(Date.now() + 1)); return readTab(me); }],
  ];
  for (const [why, end] of ends) {
    boxes.localStorage.clear();
    start();
    expect([why, end(), stored()]).toEqual([why, [], null]);
  }
  boxes.localStorage.clear();
  start();
  edit({ entries: stored().entries.map((e: object) => ({ ...e, okAt: Date.now() - TAB_MAX_AGE_MS })) });
  expect(readTab(me)).toEqual([]);
});

test("a tab that missed a clear made elsewhere writes nothing when it is left, and drops what it had written", () => {
  give("/api/roles", { a: 1 });
  writeTab();
  expect(stored().entries).toHaveLength(1);
  boxes.localStorage.set(CLEARED_KEY, String(Date.now() + 1));
  writeTab();
  expect(stored()).toBeNull();
});

test("nothing on the never lists, no secret and no undecided path is written", () => {
  const never = [...NEVER_OLD, ...NEVER, ...SECRET_PATHS, "/api/not-decided"];
  expect(never.filter((p) => tabData(p, { x: 1 }) !== undefined)).toEqual([]);
  for (const p of [...never, "/api/people-chat/t1", "/api/chats/-1001", "/api/config"]) hold(p, { text: SECRET });
  give("/api/config", { text: SECRET });
  give("/api/people-chat?thread=1", { text: SECRET });
  give("/api/roles", {});
  writeTab();
  expect(stored().entries.map((e: { url: string }) => e.url)).toEqual(["/api/roles"]);
});

test("pages' own names: notes and global memory outlive a reload; inbox, live and other machines' never", () => {
  for (const name of ["page:notes", "page:notes.roots", "page:notes.open", "page:brain.global"]) expect([name, ruleOf(name)]).toEqual([name, "keep"]);
  const never = ["page:inbox", "page:inbox.thread", "page:inbox.people", "page:telegram.history", "page:central.overview", "page:home.workers", "page:budget", "page:remotes", "page:work.remotes"];
  for (const name of never) expect([name, ruleOf(name)]).toEqual([name, "never"]);
  expect(tabData("page:work.overview", [{ name: "Shop", board: { step: "T-1", stalled: true } }])).toEqual([{ name: "Shop", board: { step: "T-1", stalled: false } }]);
});

test("nothing old reads as running now", () => {
  const now = new Date().toISOString();
  expect(tabData("/api/live", { items: [{ last_ts: now, live: 3 }] })).toMatchObject({ items: [{ live: 0 }] });
  const { items: [idle] } = tabData("/api/sessions", { items: [{ last_ts: now }] }) as { items: [{ last_ts: string }] };
  expect(Date.parse(idle.last_ts)).toBeLessThan(Date.now() - 5 * 60_000);
  expect(tabData("/api/jobs", { items: [{ id: "j", lastRun: { jobId: "j", status: "running" } }] })).toEqual({ items: [{ id: "j" }] });
  expect(tabData("/api/tasks", { items: [{ id: "T-1", lastRun: { wstatus: "running", endedAt: null } }] })).toEqual({ items: [{ id: "T-1" }] });
  expect(tabData("/api/tasks/requests", { items: [{ id: "T-1", state: "working" }] })).toEqual({ items: [{ id: "T-1", state: "next" }] });
  const { managers: [row] } = tabData("/api/managers", { managers: [{ id: "m1", cwd: "/p", status: "working", workers: 2, pid: 9, transcriptPath: SECRET, board: { step: SECRET } }], others: [], max: 5 }) as { managers: [object] };
  expect(row).toMatchObject({ status: "waiting", pid: null, transcriptPath: null });
  expect(JSON.stringify(row)).not.toMatch(new RegExp(`${SECRET}|workers`));
});

test("a chat keeps its newest finished rows in their size, without tools, images or unknown fields", () => {
  const row = (i: number, text = "t") => ({ id: `r${i}`, role: "assistant", text, toolIds: ["tool-1"], images: [SECRET], tools: [{ output: SECRET }], thinking: SECRET }) as unknown as ChatMessage;
  const many = keptChat({ rows: Array.from({ length: CHAT_ROWS + 5 }, (_, i) => row(i)) })!;
  expect([many.rows.length, many.rows[0]!.id, many.rows.at(-1)!.id]).toEqual([CHAT_ROWS, "r5", `r${CHAT_ROWS + 4}`]);
  expect(JSON.stringify(many)).not.toContain(SECRET);
  const big = keptChat({ rows: [row(1, "x".repeat(200_000)), row(2, "y".repeat(200_000))] })!;
  expect(big.rows.map((r) => r.id)).toEqual(["r2"]);
  hold("chat:big", big);
  expect(Object.keys(reload())).toEqual(["cm:chat:big"]);
  expect(keptChat({ rows: [null] })).toBeUndefined();
});

test("an entry over its size is left out and the whole stays under its own", () => {
  give("/api/roles", "x".repeat(TAB_ENTRY_BYTES));
  for (let i = 0; i < 12; i++) give(`/api/agents?n=${i}`, "x".repeat(TAB_ENTRY_BYTES - 200));
  writeTab();
  const text = boxes.sessionStorage.get(TAB_KEY)!;
  expect(text.length).toBeLessThan(TAB_TOTAL_BYTES + 1000);
  expect(stored().entries.length).toBeGreaterThan(5);
  expect(stored().entries.some((e: { url: string }) => e.url === "/api/roles")).toBe(false);
});

test("a full store keeps what was used last; a blocked one breaks nothing", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (let i = 0; i < 6; i++) { give(`/api/agents?n=${i}`, "x".repeat(1000)); await Bun.sleep(2); }
    room = 3000;
    writeTab();
    expect(stored().entries.map((e: { url: string }) => e.url)).toEqual(["/api/agents?n=5", "/api/agents?n=4"]);
    room = 0;
    writeTab();
    expect(stored()).toBeNull(); // the older copy does not come back in its place
    put("sessionStorage", { get() { throw new Error("SecurityError"); } });
    expect(readTab(me)).toEqual([]);
    expect(writeTab).not.toThrow();
    expect(dropTab).not.toThrow();
  } finally {
    warn.mockRestore();
  }
});

test("a broken copy is dropped, and one bad entry costs only itself", () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  for (const text of ["{broken", "null", "[]", '{"v":1}', JSON.stringify({ v: 1, viewer: me.viewer, since: Date.now(), entries: "x" })]) {
    boxes.sessionStorage.set(TAB_KEY, text);
    expect([text, readTab(me), stored()]).toEqual([text, [], null]);
  }
  give("/api/roles", { a: 1 });
  writeTab();
  const good = stored().entries[0];
  edit({ entries: [null, 3, { url: 1 }, { ...good, okAt: "x" }, { ...good, okAt: Date.now() + 60_000 }, { ...good, url: "/api/config" }, { ...good, url: "/api/managers", data: { managers: [null] } }, good] });
  expect(readTab(me).map((e) => e.url)).toEqual(["/api/roles"]);
  expect(peek("/api/config")).toBeUndefined();
  expect(ruleOf("/api/roles")).toBe("keep");
  warn.mockRestore();
});

test("a request's card held over a reload names no run and nothing as working", () => {
  hold("card:request.cards?k=m1", [{ anchor: "u1", runs: [{ who: "Coder", step: "Build", since: 1 }], running: 1, row: { key: "T:1", state: "working", title: "Form" } }]);
  const back = reload()["cm:card:request.cards?k=m1"];
  expect(back).toEqual([{ anchor: "u1", runs: [], running: 0, row: { key: "T:1", state: "next", title: "Form" } }]);
});
