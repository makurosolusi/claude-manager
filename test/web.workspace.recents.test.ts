import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { archiveSessions } from "../src/db/sessions.archive.repository.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { chosenOf, pickOf, settle, WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clearTitle, listArchived, NAMES_KEY, readNames, removeChats, restoreChats, stopThen, writeName } from "../src/web/lib/workspace.recents.ts";
import { BASE, makeProject } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

describe("history archived filter", () => {
  test("a chat archived by hand leaves history and shows only under archived=only; unarchiving brings it back", async () => {
    const { db, cwd } = makeProject(ctx.home);
    for (const id of ["a", "b"]) db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES (?, ?, '2025-01-01T00:00:00Z')", [id, cwd]);
    const ids = async (extra = "") => ((await (await workspaceModule.read(db, new URL(`${BASE}/api/workspace/history?root=${encodeURIComponent(cwd)}${extra}`)))!.json()) as { items: { sessionId: string }[] }).items.map((i) => i.sessionId);
    expect(await ids()).toEqual(expect.arrayContaining(["a", "b"]));
    expect(await ids("&archived=only")).toEqual([]);
    archiveSessions(db as never, ["a"], new Date("2026-01-01T00:00:00Z"));
    expect(await ids()).not.toContain("a");
    expect(await ids()).toContain("b");
    expect(await ids("&archived=only")).toEqual(["a"]);
  });
});

describe("removeChats", () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  beforeEach(() => {
    calls.length = 0;
    resetSession();
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}${init?.body ? ` ${init.body}` : ""}`);
      if (url === "/api/session") return Response.json({ token: "t", readOnly: false });
      return Response.json(url.includes("/archive") ? { archived: 1, unarchived: 0 } : { forgotten: true });
    }) as never;
  });
  afterEach(() => { globalThis.fetch = real; });

  const writes = () => calls.filter((c) => c !== "GET /api/session");

  test("archiving closes nothing itself: one call marks the chats and names the open ones, so Undo finds them as they were", async () => {
    await removeChats([{ id: "m1", live: true, sessionId: "s1" }, { id: "s2", live: false, sessionId: "s2" }]);
    expect(writes()).toEqual(['POST /api/workspace/chats/archive {"ids":["s1","s2"],"open":[{"id":"m1","sessionId":"s1"}]}']);
  });

  test("Undo of a clean-up with more chats than one call takes brings all of them back", async () => {
    await restoreChats(Array.from({ length: 501 }, (_, i) => `s${i}`));
    expect(writes().map((c) => (JSON.parse(c.slice(c.indexOf("{"))) as { unarchive: string[] }).unarchive.length)).toEqual([500, 1]);
  });

  test("listArchived asks for archived=only, pages with before, and hands back next for Show more", async () => {
    await listArchived("/p/acme");
    expect(calls.at(-1)).toContain("archived=only");
    await listArchived("/p/acme", "2025-01-01T00:00:00Z");
    expect(calls.at(-1)).toContain("before=2025-01-01T00%3A00%3A00Z");
  });
});

describe("Recents rail markup", () => {
  const root = { id: "r1", name: "acme", path_display: "/p/acme" };
  const past = { sessionId: "s1", title: "Old chat", cwd: null, lastTs: "2020-01-01T00:00:00Z", agent: "claude", continueOptions: ["resume"], workspace: true } as never;
  const html = renderToStaticMarkup(createElement(WorkspaceRail, { roots: [root], root, chatId: undefined, onNavigate: () => {}, recents: { live: [], past: [past], loaded: true, more: false, loadMore: () => {} } }));

  test("a past chat has a menu, its group has Clear, and the rail has an Archived toggle", () => {
    expect(html).toContain('aria-label="More for Old chat"');
    expect(html).toContain('aria-label="Clear Older"');
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*Archived/);
  });

  test("the confirm title names the count", () => {
    expect(clearTitle(12, "Older")).toBe("Clear 12 chats from Older?");
    expect(clearTitle(1, "Older")).toBe("Clear 1 chat from Older?");
  });

  test("past names are kept under one storage key", () => {
    expect(NAMES_KEY).toBe("cm-workspace-past-names");
  });
});

describe("review fixes", () => {
  test("a single Delete of an open chat stops it and trashes it, like bulk", async () => {
    const live = { kind: "live", c: { id: "m1", sessionId: "s1" }, title: "Sales", at: null } as never;
    expect(pickOf(live)).toEqual({ id: "m1", live: true, sessionId: "s1", title: "Sales" });
    // An open chat that never ran /clear has no `sessionId`: its session is its id. It used to pick null, so a Delete sent
    // `ids: []` (400 "name at least one chat") after already stopping the chat.
    const plain = buildSidebar({ roots: [{ id: "/p", name: "p", path_display: "/p" }], doc: emptySidebar(), managers: [{ id: "m9", cwd: "/p", status: "waiting", createdAt: "2026-12-03T09:00:00Z" } as ManagerRow], titleOf: () => "Plain", sort: "manual", filters: NO_FILTERS, query: "", now: 0 }).all[0]!.chats[0]!;
    expect(pickOf({ kind: "live", c: plain, title: "Plain", at: null }).sessionId).toBe("m9");
    const done: string[] = [];
    await stopThen([pickOf(live)], async (id) => void done.push(`stop ${id}`), async (ids) => void done.push(`trash ${ids.join(",")}`));
    expect(done).toEqual(["stop m1", "trash s1"]);
  });

  test("a failure names the chats already stopped, and deletes nothing when a stop failed", async () => {
    const trashed: string[][] = [];
    const picks = [{ id: "m1", live: true, sessionId: "s1", title: "First" }, { id: "m2", live: true, sessionId: "s2", title: "Second" }];
    const failing = async (id: string) => { if (id === "m2") throw new Error("busy"); };
    await expect(stopThen(picks, failing, async (ids) => void trashed.push(ids))).rejects.toMatchObject({ stage: "stop", stopped: ['"First"'] });
    expect(trashed).toEqual([]);
    await expect(stopThen(picks, async () => {}, async () => { throw new Error("db locked"); })).rejects.toMatchObject({ stage: "act", stopped: ['"First"', '"Second"'] });
  });

  test("the rail reads Recents again after a failed action too", async () => {
    const seen: string[] = [];
    await settle(async () => { throw new Error("x"); }, { onChanged: () => seen.push("changed"), onFail: () => seen.push("failed"), then: () => seen.push("then") });
    await settle(async () => {}, { onChanged: () => seen.push("changed"), onFail: () => seen.push("failed"), then: () => seen.push("then") });
    expect(seen).toEqual(["failed", "changed", "changed", "then"]);
  });

  test("picked chats a search hides still count, so the selection bar stays", () => {
    expect(chosenOf(["a", "b", "c"], new Set(["a", "c"]), (x) => x)).toEqual(["a", "c"]);
  });

  test("local names keep only strings and each write starts from what storage holds now", () => {
    const m = new Map<string, string>([[NAMES_KEY, JSON.stringify({ s1: "One", bad: 5, obj: { x: 1 } })]]);
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readNames(store)).toEqual({ s1: "One" });
    m.set(NAMES_KEY, JSON.stringify({ s1: "One", s9: "From another tab" })); // another tab wrote meanwhile
    writeName("s2", "Two", store);
    expect(JSON.parse(m.get(NAMES_KEY)!)).toEqual({ s1: "One", s9: "From another tab", s2: "Two" });
    expect(readNames({ getItem: () => "[1,2]" })).toEqual({});
  });
});
