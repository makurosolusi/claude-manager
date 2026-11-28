import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { SessionGroups, SessionSettingsResponse, SessionsResponse } from "../src/server/dashboard.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
// test-only fixtures: id -> [project, requests]; s3 and s4 are empty sessions
const SESSIONS: Record<string, [string, number]> = { s0: ["/w/a", 3], s1: ["/w/a", 2], s2: ["/w/b", 1], s3: ["/w/a", 0], s4: ["/w/b", 0] };
let db: Database;

function seed() {
  Object.entries(SESSIONS).forEach(([id, [cwd, n]], i) => {
    const ts = new Date(Date.now() - (i + 1) * 3_600_000).toISOString(); // s0 newest
    db.run("INSERT INTO sessions (id, project_cwd, first_ts, last_ts) VALUES (?, ?, ?, ?)", [id, cwd, ts, ts]);
    for (let k = 0; k < n; k++) {
      db.run(
        `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
         VALUES (?, ?, ?, 'claude-sonnet-5-5', 1, 0, 0, 0, 1, 0, 0, 1, 'test', 0)`,
        [`m-${id}-${k}`, id, ts],
      );
    }
  });
}

const call = async (path: string, init?: RequestInit, session: WriteSession = RW) => (await handleRequest(new Request(BASE + path, init), db, PORT, undefined, session))!;
const list = async (query = "") => (await (await call(`/api/sessions${query}`)).json()) as SessionsResponse;
const ids = (r: SessionsResponse) => r.items.map((i) => i.id);
const msg = async (res: Response) => ((await res.json()) as { error: string }).error;
const HEADERS = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
const send = (method: string, path: string, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  call(path, { method, headers: { ...HEADERS, ...over.headers }, body: typeof body === "string" ? body : JSON.stringify(body) }, over.session);
const archive = (body: unknown, over = {}) => send("PUT", "/api/sessions/archive", body, over);
const forget = (body: unknown, over = {}) => send("POST", "/api/sessions/forget", body, over);
const settings = async (session?: WriteSession) => (await (await call("/api/sessions/settings", undefined, session)).json()) as SessionSettingsResponse;
async function patch(body: unknown, over: { headers?: Record<string, string>; session?: WriteSession; match?: string | null } = {}) {
  const match = over.match === undefined ? (await settings()).etag : over.match;
  return send("PATCH", "/api/sessions/settings", body, { ...over, headers: { ...over.headers, ...(match === null ? {} : { "if-match": match }) } });
}
const count = (table: string) => db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;

beforeEach(() => {
  db = openDb();
  seed();
});
afterEach(() => db.close());

describe("GET /api/sessions archived filter", () => {
  test("empty sessions are archived by default; counts ignore the mode", async () => {
    const r = await list();
    expect([ids(r), r.total, r.archived_count]).toEqual([["s0", "s1", "s2"], 3, 2]);
    expect("empty_count" in r).toBe(false);
    expect(r.items.every((i) => !i.archived && i.archived_reason === null)).toBe(true);
    const only = await list("?archived=only");
    expect([ids(only), only.total]).toEqual([["s3", "s4"], 2]);
    expect(only.items.map((i) => [i.archived, i.archived_reason])).toEqual([[true, "empty"], [true, "empty"]]);
    expect((await list("?archived=include")).total).toBe(5);
  });

  test("manual archive: reason, paging, facets and grouped aggregates respect the filter", async () => {
    expect(await (await archive({ archive: ["s0", "s3", "nope"] })).json()).toEqual({ archived: 2, unarchived: 0 });
    const all = await list("?archived=include");
    expect(all.items.map((i) => [i.id, i.archived_reason])).toEqual([["s0", "manual"], ["s1", null], ["s2", null], ["s3", "manual"], ["s4", "empty"]]);
    const p1 = await list("?pageSize=1");
    const p2 = await list("?pageSize=1&page=2");
    expect([ids(p1), ids(p2), p1.total, p1.archived_count]).toEqual([["s1"], ["s2"], 2, 3]);
    const facets = await list("?facets=1");
    expect(facets.facets!.project).toEqual([{ value: "/w/a", count: 1 }, { value: "/w/b", count: 1 }]);
    const groups = (await (await call("/api/sessions/groups?by=project")).json()) as SessionGroups;
    expect(groups.groups.map((g) => [g.key, g.count, g.requests])).toEqual([["/w/a", 1, 2], ["/w/b", 1, 1]]);
    const onlyGroups = (await (await call("/api/sessions/groups?by=project&archived=only")).json()) as SessionGroups;
    expect(onlyGroups.groups.map((g) => [g.key, g.count, g.requests])).toEqual([["/w/a", 2, 3], ["/w/b", 1, 0]]);
  });

  test("counts follow the other filters", async () => {
    const r = await list("?project=/w/b");
    expect([ids(r), r.archived_count]).toEqual([["s2"], 1]);
  });

  test("turning the empty rule off shows empty sessions", async () => {
    expect(await settings()).toEqual({ archiveEmptySessions: true, etag: "none" });
    const res = await patch({ archiveEmptySessions: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as SessionSettingsResponse).archiveEmptySessions).toBe(false);
    expect(JSON.parse(readFileSync(configPath(), "utf8")).archiveEmptySessions).toBe(false);
    const r = await list();
    expect([r.total, r.archived_count]).toEqual([5, 0]);
    expect(ids(await list("?archived=only"))).toEqual([]);
  });

  test("unknown archived value is 400", async () => {
    const res = await call("/api/sessions?archived=all");
    expect([res.status, await msg(res)]).toEqual([400, 'invalid archived "all": use one of exclude, only, include']);
    expect((await call("/api/sessions/groups?by=project&archived=x")).status).toBe(400);
  });
});

describe("PUT /api/sessions/archive", () => {
  test("unarchive restores a manual archive", async () => {
    await archive({ archive: ["s0"] });
    expect(await (await archive({ unarchive: ["s0", "s1"] })).json()).toEqual({ archived: 0, unarchived: 1 });
    expect(ids(await list())).toEqual(["s0", "s1", "s2"]);
  });

  test("a manually archived session is active again after new activity, and can be archived again", async () => {
    await archive({ archive: ["s0"] });
    db.run("UPDATE sessions SET archived_at = ? WHERE id = 's0'", [new Date(Date.now() - 30 * 60_000).toISOString()]); // archived 30 min ago, after its last request (1h ago)
    expect(ids(await list())).toEqual(["s1", "s2"]);
    const later = new Date(Date.now() - 10 * 60_000).toISOString(); // ingest moves sessions.last_ts along with each new request
    db.run("INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES ('m-late', 's0', ?, 'claude-sonnet-5-5', 1, 0, 0, 0, 1, 0, 0, 1, 'test', 0)", [later]);
    db.run("UPDATE sessions SET last_ts = ? WHERE id = 's0'", [later]);
    const r = await list("?archived=include");
    expect(r.items.find((i) => i.id === "s0")).toMatchObject({ archived: false, archived_reason: null });
    expect(ids(await list())).toEqual(["s0", "s1", "s2"]);
    expect(await (await archive({ archive: ["s0"] })).json()).toEqual({ archived: 1, unarchived: 0 }); // the stale mark is renewed
    expect(ids(await list())).toEqual(["s1", "s2"]);
    db.run("UPDATE sessions SET last_ts = ? WHERE id = 's0'", [new Date(Date.now() + 120_000).toISOString()]); // active again
    expect(await (await archive({ unarchive: ["s0"] })).json()).toEqual({ archived: 0, unarchived: 1 }); // unarchive still clears a stale mark
    expect(db.query("SELECT archived_at FROM sessions WHERE id = 's0'").get()).toEqual({ archived_at: null });
  });

  test("400 for bad bodies; nothing written", async () => {
    const bodies: unknown[] = [[], "null", { bogus: [] }, { archive: "s0" }, { archive: [1] }, { archive: [""] }, { archive: ["x".repeat(201)] }, { archive: Array.from({ length: 300 }, (_, i) => `a${i}`), unarchive: Array.from({ length: 201 }, (_, i) => `b${i}`) }];
    for (const body of bodies) expect([JSON.stringify(body).slice(0, 30), (await archive(body)).status]).toEqual([JSON.stringify(body).slice(0, 30), 400]);
    expect(db.query("SELECT COUNT(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get()).toEqual({ n: 0 });
  });
});

describe("POST /api/sessions/forget", () => {
  test("409 lists non-archived ids and deletes nothing", async () => {
    await archive({ archive: ["s0"] });
    const res = await forget({ ids: ["s0", "s1", "nope"], confirm: true });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { ids: string[] }).ids).toEqual(["s1", "nope"]);
    expect([count("sessions"), count("requests"), count("forgotten_sessions")]).toEqual([5, 6, 0]);
  });

  test("forgets manual and empty archived sessions with all their rows", async () => {
    await archive({ archive: ["s0"] });
    const res = await forget({ ids: ["s0", "s3"], confirm: true });
    expect([res.status, await res.json()]).toEqual([200, { forgotten: 2 }]);
    expect([count("sessions"), count("requests"), count("forgotten_sessions")]).toEqual([3, 3, 2]);
    expect((await list("?archived=include")).total).toBe(3);
  });

  test("409 for an empty session still in its idle window until it is archived by hand", async () => {
    db.run("UPDATE sessions SET last_ts = ? WHERE id = 's3'", [new Date(Date.now() - 60_000).toISOString()]); // first turn, no request yet
    const res = await forget({ ids: ["s3", "s4"], confirm: true });
    const body = (await res.json()) as { error: string; ids: string[] };
    expect([res.status, body.ids]).toEqual([409, ["s3"]]);
    expect(body.error).toContain("archive them by hand first");
    expect([count("sessions"), count("forgotten_sessions")]).toEqual([5, 0]);
    await archive({ archive: ["s3"] });
    expect(await (await forget({ ids: ["s3", "s4"], confirm: true })).json()).toEqual({ forgotten: 2 });
  });

  test("400 without confirm: true or with bad ids", async () => {
    await archive({ archive: ["s0"] });
    for (const body of [{ ids: ["s0"] }, { ids: ["s0"], confirm: "yes" }, { ids: [], confirm: true }, { ids: "s0", confirm: true }, { ids: Array.from({ length: 501 }, (_, i) => `x${i}`), confirm: true }]) {
      expect((await forget(body)).status).toBe(400);
    }
    expect(count("sessions")).toBe(5);
  });
});

describe("PATCH /api/sessions/settings", () => {
  test("428 without If-Match, 412 on a stale etag (before body checks), 400 on a bad body", async () => {
    const none = await patch({ archiveEmptySessions: false }, { match: null });
    expect([none.status, await msg(none)]).toEqual([428, "If-Match header is required"]);
    expect((await patch({ archiveEmptySessions: false }, { match: "stale" })).status).toBe(412);
    expect((await patch({ bogus: 1 }, { match: "stale" })).status).toBe(412);
    expect((await patch({ archiveEmptySessions: "no" })).status).toBe(400);
    expect((await patch({ bogus: 1 })).status).toBe(400);
    expect(existsSync(configPath())).toBe(false);
  });

  test("a no-op PATCH writes nothing", async () => {
    expect((await patch({ archiveEmptySessions: true })).status).toBe(200);
    expect(existsSync(configPath())).toBe(false);
  });
});

describe("write guard on every session write", () => {
  const writes: [string, string, unknown][] = [
    ["PUT", "/api/sessions/archive", { archive: ["s0"] }],
    ["POST", "/api/sessions/forget", { ids: ["s3"], confirm: true }],
    ["PATCH", "/api/sessions/settings", { archiveEmptySessions: false }],
  ];
  const ifMatch = { "if-match": "none" };

  test("403 read-only and the CSRF set; nothing written", async () => {
    for (const [method, path, body] of writes) {
      const at = `${method} ${path}`;
      expect([at, (await send(method, path, body, { session: RO, headers: ifMatch })).status]).toEqual([at, 403]);
      expect([at, (await send(method, path, body, { headers: { ...ifMatch, origin: "http://evil.example" } })).status]).toEqual([at, 403]);
      expect([at, (await send(method, path, body, { headers: { ...ifMatch, "sec-fetch-site": "cross-site" } })).status]).toEqual([at, 403]);
      expect([at, (await send(method, path, body, { headers: { ...ifMatch, "x-cm-token": "wrong" } })).status]).toEqual([at, 403]);
      expect([at, (await send(method, path, body, { headers: { ...ifMatch, "content-type": "text/plain" } })).status]).toEqual([at, 415]);
      expect([at, (await send(method, path, "{not json", { headers: ifMatch })).status]).toEqual([at, 400]);
      expect([at, (await send(method, path, body, { headers: { ...ifMatch, host: "evil.example" } })).status]).toEqual([at, 403]);
    }
    expect([count("sessions"), count("forgotten_sessions"), existsSync(configPath())]).toEqual([5, 0, false]);
    expect(db.query("SELECT COUNT(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get()).toEqual({ n: 0 });
  });

  test("wrong methods are 405; GET settings works read-only; no CORS headers", async () => {
    expect((await call("/api/sessions/archive")).status).toBe(405);
    expect((await call("/api/sessions/forget")).status).toBe(405);
    expect((await send("POST", "/api/sessions/archive", {})).status).toBe(405);
    expect((await send("PUT", "/api/sessions/settings", {})).status).toBe(405);
    expect((await settings(RO)).archiveEmptySessions).toBe(true);
    const responses = [await archive({ archive: ["s0"] }), await forget({ ids: ["s0"], confirm: true }), await patch({ archiveEmptySessions: false }), await call("/api/sessions"), await call("/api/sessions/settings")];
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect([...res.headers.keys()].filter((h) => h.startsWith("access-control-"))).toEqual([]);
    }
  });
});
