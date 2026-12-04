import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { archiveSessions } from "../src/db/sessions.archive.repository.ts";
import { workspaceModule } from "../src/server/workspace.api.ts";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clearTitle, listArchived, NAMES_KEY, removeChats } from "../src/web/lib/workspace.recents.ts";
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
    await expect(removeChats([{ id: "m1", live: true, sessionId: "s1" }])).rejects.toThrow(/stopping chat m1 failed/);
    expect(calls.some((c) => c.includes("/archive"))).toBe(false);
  });

  test("listArchived asks for archived=only", async () => {
    await listArchived("/p/acme");
    expect(calls.at(-1)).toContain("archived=only");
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
