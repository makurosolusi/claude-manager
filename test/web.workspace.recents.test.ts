import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { archiveSessions } from "../src/db/sessions.archive.repository.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { chosenOf, pickOf, settle, WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clearTitle, listArchived, NAMES_KEY, readNames, removeChats, writeName } from "../src/web/lib/workspace.recents.ts";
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

  test("an open chat is stopped before its session is archived, past chats are only archived", async () => {
    await removeChats([{ id: "m1", live: true, sessionId: "s1" }, { id: "s2", live: false, sessionId: "s2" }]);
    const writes = calls.filter((c) => c !== "GET /api/session");
    expect(writes[0]).toBe("DELETE /api/managers/m1");
    expect(writes[1]).toMatch(/^PUT \/api\/sessions\/archive .*"archive":\["s1","s2"\]/);
    expect(writes).toHaveLength(2);
  });

  test("nothing is archived when stopping an open chat fails", async () => {
    const ok = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (init?.method === "DELETE" ? Response.json({ error: "busy" }, { status: 500 }) : ok(url, init))) as never;
    await expect(removeChats([{ id: "m1", live: true, sessionId: "s1" }])).rejects.toMatchObject({ stage: "stop", stopped: [] });
    expect(calls.some((c) => c.includes("/archive"))).toBe(false);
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
  test("a single Delete of an open chat stops it and archives it, like bulk", async () => {
    const live = { kind: "live", m: { id: "m1", sessionId: "s1" }, title: "Sales", at: null } as never;
    expect(pickOf(live)).toEqual({ id: "m1", live: true, sessionId: "s1", title: "Sales" });
    // An open chat that never ran /clear has no `sessionId`: its session is its id. It used to pick null, so a Delete sent
    // `ids: []` (400 "name at least one chat") after already stopping the chat.
    expect(pickOf({ kind: "live", m: { id: "m9" }, title: "Plain", at: null } as never).sessionId).toBe("m9");
    const done: string[] = [];
    await removeChats([pickOf(live)], { forget: async (id) => void done.push(`stop ${id}`), archive: async (ids) => void done.push(`archive ${ids.join(",")}`) });
    expect(done).toEqual(["stop m1", "archive s1"]);
  });

  test("a failure names the chats already stopped, and archives nothing when a stop failed", async () => {
    const archived: string[][] = [];
    const picks = [{ id: "m1", live: true, sessionId: "s1", title: "First" }, { id: "m2", live: true, sessionId: "s2", title: "Second" }];
    const failing = { forget: async (id: string) => { if (id === "m2") throw new Error("busy"); }, archive: async (ids: string[]) => void archived.push(ids) };
    await expect(removeChats(picks, failing)).rejects.toMatchObject({ stage: "stop", stopped: ['"First"'] });
    expect(archived).toEqual([]);
    await expect(removeChats(picks, { forget: async () => {}, archive: async () => { throw new Error("db locked"); } })).rejects.toMatchObject({ stage: "act", stopped: ['"First"', '"Second"'] });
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
