// The last view kept in the browser (F5, docs/plans/fast-dashboard.md): what may be stored, whose it is, and when it goes.
import { afterEach, expect, spyOn, test } from "bun:test";
import { SECRET_PATHS } from "../src/server/api.gzip.ts";
import { VIEW_BOOT_ID, VIEW_DB, type ViewBoot } from "../src/server/view.boot.ts";
import { peek, resetStore, seed } from "../src/web/lib/api.store.ts";
import { mayKeep, mayKeepUrl, namesAndNumbers } from "../src/web/lib/view.allow.ts";
import {
  BOOT_ID, DB_NAME, MAX_AGE_MS, MAX_ENTRY_BYTES, MAX_TOTAL_BYTES, SAVE_DELAY_MS,
  clearView, keepView, keepingFetch, readBoot, restoreView, viewWasRestored, type ViewStorage,
} from "../src/web/lib/view.store.ts";

// test-only values
const boot: ViewBoot = { v: "1.0.0", schema: 1, viewer: "viewer-a", paired: false, privacy: false };
const SECRET = "test-only-chat-text";

function memory(record?: unknown): ViewStorage & { record: unknown; saves: number } {
  const s = {
    record, saves: 0,
    load: async () => s.record,
    save: async (r: unknown) => { s.saves++; s.record = structuredClone(r); },
    clear: async () => { s.record = undefined; },
  };
  return s;
}
const entry = (url: string, data: unknown, okAt = Date.now()) => ({ url, path: url.split("?", 1)[0]!, data, okAt });
const saved = () => Bun.sleep(SAVE_DELAY_MS + 100);

afterEach(async () => {
  await clearView();
  resetStore();
});

test("the browser's names are the server's", () => {
  expect([DB_NAME, BOOT_ID]).toEqual([VIEW_DB, VIEW_BOOT_ID]);
  expect(readBoot({ getElementById: () => ({ textContent: JSON.stringify(boot) }) as HTMLElement })).toEqual(boot);
  expect(readBoot({ getElementById: () => null })).toBeUndefined();
});

test("only the listed paths are kept; chats, notes, files and secrets are refused", () => {
  const denied = [
    ...SECRET_PATHS, "/api/session", "/api/approvals", "/api/needs", "/api/policy", "/api/privacy", "/api/sessions", "/api/sessions/s1",
    "/api/managers/m1", "/api/workspace/history", "/api/notes",
    "/api/memory", "/api/workspace/files", "/api/browser", "/api/devices", "/api/config", "/api/search", "/api/jobs", "/api/agents/x",
    "/api/divisions", "/api/whatsnew", "/api/people",
  ];
  expect(denied.filter((p) => mayKeep(p, false))).toEqual([]);
  // Chat titles are chat content: only this computer keeps the chat list, and "not said" counts as another device.
  expect([mayKeep("/api/managers", false), mayKeep("/api/managers", true), mayKeep("/api/managers")]).toEqual([true, false, false]);
  expect(mayKeepUrl("/api/projects?since=2026-12-01&page=1")).toBe(true);
  expect(mayKeepUrl(`/api/projects?q=${SECRET}`)).toBe(false);
});

test("text outside the list is blanked, names and numbers stay", () => {
  expect(namesAndNumbers({
    biggest: { title: SECRET }, items: [{ name: "Shop", title: SECRET, description: SECRET, cost_usd: 2, prompt: SECRET }],
    warnings: [SECRET], tools: ["Read"], tiers: { deep: "model-x" }, revoked: { reason: SECRET }, later: { newField: SECRET },
  })).toEqual({
    biggest: null, items: [{ name: "Shop", title: "", description: "", cost_usd: 2, prompt: "" }],
    warnings: [], tools: ["Read"], tiers: { deep: "model-x" }, revoked: { reason: "" }, later: { newField: "" },
  });
});

test("a chat text or a secret path never lands in storage", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  const answer = { items: [{ session_id: "s1", title: SECRET, agent: "main" }], token: SECRET };
  const fetching = keepingFetch(async () => Response.json(answer));
  for (const url of ["/api/agent-use", "/api/session", "/api/workspace/history", "/api/workspace/files/text?path=.env", "/api/managers"]) {
    expect(await (await fetching(url)).json()).toEqual(answer); // the reader gets it whole
  }
  await fetching("/api/tiers", { method: "POST" });
  await saved();
  const text = JSON.stringify(store.record);
  expect(text).not.toContain(SECRET);
  expect((store.record as { entries: { url: string }[] }).entries.map((e) => e.url)).toEqual(["/api/agent-use"]);
});

test("an answer asked for earlier never replaces a newer one, and a saved sidebar is kept", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  let late = (_: Response) => {};
  const older = keepingFetch(() => new Promise((resolve) => { late = resolve; }))("/api/tiers");
  await Bun.sleep(5);
  await keepingFetch(async () => Response.json({ days: 2 }))("/api/tiers");
  late(Response.json({ days: 1 }));
  await older;
  const doc = { v: 1, order: [], chatOrder: {}, member: {}, pins: [], pinnedChats: ["new-pin"], hidden: [], alias: {}, removed: [], seen: {}, groups: [] };
  await keepingFetch(async () => Response.json({ doc, etag: "e" }))("/api/workspace/sidebar", { method: "PUT" });
  await saved();
  const entries = (store.record as { entries: { url: string; data: unknown }[] }).entries;
  expect(entries.find((e) => e.url === "/api/tiers")!.data).toEqual({ days: 2 });
  expect(entries.find((e) => e.url === "/api/workspace/sidebar")!.data).toMatchObject({ doc: { pinnedChats: ["new-pin"] } });
});

test("after the clock is set back, a newer answer replaces one stamped in the future", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  keepView(entry("/api/tiers", { days: 1 }, Date.now() + 60_000));
  keepView(entry("/api/tiers", { days: 2 }));
  await saved();
  expect((store.record as { entries: { data: unknown }[] }).entries.map((e) => e.data)).toEqual([{ days: 2 }]);
});

test("the name the owner calls a manager by is not kept", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  keepView(entry("/api/managers", { managers: [{ id: "m1", cwd: "/p", callName: SECRET, animal: "cat" }], others: [], max: 5 }));
  await saved();
  const text = JSON.stringify(store.record);
  expect(text).toContain('"m1"');
  expect(text).not.toContain(SECRET);
});

test("what was kept is shown after a reload, until it is read again", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  keepView(entry("/api/overview?since=1&range=7d", { total: { requests: 3 } }));
  await saved();
  const entries = await restoreView(boot, 100, store);
  expect(viewWasRestored()).toBe(true);
  seed(entries);
  expect(peek("/api/overview?range=7d")).toMatchObject({ data: { total: { requests: 3 } }, restored: true });
});

test("another viewer, version or schema, and privacy mode, drop what is stored", async () => {
  const record = { v: boot.v, schema: boot.schema, viewer: boot.viewer, entries: [entry("/api/tiers", { days: 30 })] };
  for (const change of [{ viewer: "viewer-b" }, { v: "2.0.0" }, { schema: 2 }, { privacy: true }]) {
    const store = memory(record);
    expect(await restoreView({ ...boot, ...change }, 100, store)).toEqual([]);
    expect(store.record).toBeUndefined();
  }
  const store = memory();
  await restoreView({ ...boot, privacy: true }, 100, store);
  keepView(entry("/api/tiers", { days: 30 }));
  await saved();
  expect(store.saves).toBe(0);
});

test("entries over 24 hours or over the caps are left out", async () => {
  const store = memory({ v: boot.v, schema: boot.schema, viewer: boot.viewer, entries: [entry("/api/tiers", {}, Date.now() - MAX_AGE_MS - 1)] });
  expect(await restoreView(boot, 100, store)).toEqual([]);
  const big = (size: number) => ({ items: [{ name: "x".repeat(size) }] });
  keepView(entry("/api/roles", big(MAX_ENTRY_BYTES)));
  const size = MAX_ENTRY_BYTES - 1_000;
  const count = Math.ceil(MAX_TOTAL_BYTES / size) + 1;
  for (let page = 0; page < count; page++) keepView(entry(`/api/projects?page=${page}`, big(size), Date.now() - 1_000 + page));
  await saved();
  const urls = (store.record as { entries: { url: string }[] }).entries.map((e) => e.url);
  expect(urls).not.toContain("/api/roles");
  expect(urls[0]).toBe(`/api/projects?page=${count - 1}`);
  expect(urls).not.toContain("/api/projects?page=0");
  expect(JSON.stringify(store.record).length).toBeLessThan(MAX_TOTAL_BYTES + 1_000);
});

test("a clear stops a save that was waiting", async () => {
  const store = memory();
  await restoreView(boot, 100, store);
  keepView(entry("/api/tiers", { days: 30 }));
  await clearView();
  await saved();
  expect([store.saves, store.record]).toEqual([0, undefined]);
});

test("blocked, full or silent storage never breaks the page", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const broken = async () => { throw new Error("storage blocked"); };
  expect(await restoreView(boot, 100, { load: broken, save: broken, clear: broken })).toEqual([]);
  keepView(entry("/api/tiers", { days: 30 }));
  await saved();
  await clearView();
  const never = () => new Promise<never>(() => {});
  expect(await restoreView(boot, 20, { load: never, save: broken, clear: broken })).toEqual([]);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});
