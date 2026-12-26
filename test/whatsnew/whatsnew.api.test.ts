import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { markActor } from "../../src/server/access.guard.ts";
import { MEDIA_PREFIX, SEEN_PATH, WHATSNEW_PATH, whatsnewModule } from "../../src/server/whatsnew.api.ts";
import { appDir } from "../../src/app.paths.ts";
import { defaultSeen, loadSeen, markAllSeen, markToast, MAX_SEEN_IDS,saveSeen, seenPath } from "../../src/whatsnew/whatsnew.seen.store.ts";
import { loadNotes } from "../../src/whatsnew/whatsnew.source.ts";
import type { ReleaseNotes, WhatsnewView } from "../../src/whatsnew/whatsnew.types.ts";
import { MIN_PAGE, releasesSince, unreadCount, whatsnewView } from "../../src/whatsnew/whatsnew.view.ts";
import { BASE, PORT, RO, RW, TOKEN } from "../claude.fixture.ts";
import { expectMode } from "../test.platform.ts";
import { useTempHome } from "../test.home.ts";

useTempHome();

const item = (id: string) => ({ id, category: "new" as const, title: id, body: "", highlight: false, links: [] });
const NOTES: ReleaseNotes = { // test-only
  version: "3.2.0", builtAt: "2026-12-14T00:00:00.000Z",
  releases: [
    { version: null, date: "2026-12-14", items: [item("u1"), item("u2")] },
    { version: "3.2.0", date: "2026-12-10", items: [item("a"), item("b")] },
    { version: "3.1.0", date: "2026-12-01", items: [item("c")] },
    { version: "3.0.0", date: "2026-11-01", items: [item("d")] },
  ],
};

describe("seen store and view", () => {
  test("a missing file counts the release before this version as seen; a broken file reads the same", () => {
    expect(defaultSeen(NOTES)).toEqual({ version: "3.1.0", unreleasedIds: [], toastFor: null });
    expect(loadSeen(NOTES).version).toBe("3.1.0");
    expect(unreadCount(NOTES.releases, loadSeen(NOTES))).toBe(4);
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(seenPath(), "{not json");
    expect(loadSeen(NOTES)).toEqual(defaultSeen(NOTES));
  });

  test("a seen file from before `marked` is a returning user; the toast alone keeps a first visit", () => {
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(seenPath(), JSON.stringify({ version: "3.1.0", unreleasedIds: [], toastFor: null }));
    expect(loadSeen(NOTES).marked).toBe(true);
    rmSync(seenPath());
    markToast(NOTES, "k");
    expect(loadSeen(NOTES).marked).toBeUndefined();
  });

  test("Mark all as seen clears unread, keeps the toast key, caps ids, and writes an owner-only file", () => {
    saveSeen({ version: null, unreleasedIds: Array.from({ length: MAX_SEEN_IDS + 10 }, (_, i) => `old${i}`), toastFor: "k" });
    const seen = markAllSeen(NOTES);
    expect(seen.version).toBe("3.2.0");
    expect(seen.toastFor).toBe("k");
    expect(markToast(NOTES, "k2").marked).toBe(true); // still not a first visit after the toast rewrites the file
    expect(seen.unreleasedIds).toHaveLength(MAX_SEEN_IDS);
    expect(seen.unreleasedIds.slice(-2)).toEqual(["u1", "u2"]);
    expect(unreadCount(NOTES.releases, loadSeen(NOTES))).toBe(0);
    expectMode(seenPath(), 0o600);
  });

  test("paging keeps Unreleased and the newest release together; totals cover every page", () => {
    const v = whatsnewView(NOTES, defaultSeen(NOTES), 0, 1);
    expect(v.releases.map((r) => r.version)).toEqual([null, "3.2.0"]);
    expect(v.releases).toHaveLength(MIN_PAGE);
    expect(v.total).toBe(4);
    expect(v.unread).toBe(4);
    expect(whatsnewView(NOTES, defaultSeen(NOTES), 2, 2).releases.map((r) => r.version)).toEqual(["3.1.0", "3.0.0"]);
  });

  test("releasesSince: default is Unreleased plus the latest release; --since lists every newer one", () => {
    expect(releasesSince(NOTES.releases).map((r) => r.version)).toEqual([null, "3.2.0"]);
    expect(releasesSince(NOTES.releases, "3.0.0").map((r) => r.version)).toEqual([null, "3.2.0", "3.1.0"]);
    expect(releasesSince(NOTES.releases, "3.2.0").map((r) => r.version)).toEqual([null]);
  });
});

const get = async (path: string) => (await whatsnewModule.read(undefined as never, new URL(`${BASE}${path}`)))!;
const put = async (body: unknown, o: { agent?: boolean; session?: typeof RW } = {}) => {
  const req = new Request(`${BASE}${SEEN_PATH}`, { method: "PUT", body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
  if (o.agent) markActor(req, "manager:abc");
  const res = await whatsnewModule.write(req, undefined as never, SEEN_PATH, o.session ?? RW, PORT);
  return { status: res.status, body: (await res.json()) as any };
};

describe("/api/whatsnew", () => {
  test("GET answers a paged view of this build's notes", async () => {
    const res = await get(`${WHATSNEW_PATH}?offset=0&limit=2`);
    expect(res.status).toBe(200);
    const v = (await res.json()) as WhatsnewView;
    expect(v.version).toBe(loadNotes().version);
    expect(v.releases.length).toBeLessThanOrEqual(2);
    expect(v.total).toBe(loadNotes().releases.length);
    expect(v.seen).toHaveProperty("unreleasedIds");
    expect(typeof v.unread).toBe("number");
    expect((await get(`${WHATSNEW_PATH}?limit=x`)).status).toBe(400);
    expect((await get(`${WHATSNEW_PATH}?offset=-1`)).status).toBe(400);
  });

  test("PUT seen: the owner marks all seen or the toast; agents, read-only and bad bodies are refused", async () => {
    const agent = await put({ all: true }, { agent: true });
    expect(agent.status).toBe(403);
    expect(agent.body.error).toContain("Only the owner");
    expect((await put({ all: true }, { session: RO })).status).toBe(403);
    expect((await put({})).status).toBe(400);
    expect((await put({ all: true, toastFor: "x" })).status).toBe(400);
    expect(() => readFileSync(seenPath())).toThrow(); // nothing written by the refused calls
    const all = await put({ all: true });
    expect(all.status).toBe(200);
    expect(all.body.unread).toBe(0);
    const toast = await put({ toastFor: "3.2.0+2026" });
    expect(toast.body.seen.toastFor).toBe("3.2.0+2026");
    expect(toast.body.unread).toBe(0);
    expect(whatsnewModule.isWrite("PUT", SEEN_PATH)).toBe(true);
    expect(whatsnewModule.isWrite("PUT", WHATSNEW_PATH)).toBe(false);
  });

  test("media: a path with .. or a slash is 400, an unknown name is 404", async () => {
    expect((await get(`${MEDIA_PREFIX}..%2Fpackage.json`)).status).toBe(400);
    expect((await get(`${MEDIA_PREFIX}a..png`)).status).toBe(400);
    expect((await get(`${MEDIA_PREFIX}%zz`)).status).toBe(400);
    expect((await get(`${MEDIA_PREFIX}missing.png`)).status).toBe(404);
  });
});
