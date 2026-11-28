import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { HiddenListResponse } from "../src/projects/projects.hidden.ts";
import type { ProjectsResponse } from "../src/server/dashboard.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
// test-only fixtures: cwd -> cost; "%" and "_" probe wildcard handling
const PROJECTS: Record<string, number> = { "/w/a": 5, "/w/a/sub": 4, "/w/ab": 3, "/w/%x": 2, "/w/c": 1 };
let db: Database;

function seed() {
  const ts = new Date().toISOString();
  Object.entries(PROJECTS).forEach(([cwd, cost], i) => {
    db.run("INSERT INTO sessions (id, project_cwd, first_ts, last_ts) VALUES (?, ?, ?, ?)", [`s${i}`, cwd, ts, ts]);
    db.run(
      `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
       VALUES (?, ?, ?, 'claude-sonnet-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'test', 0)`,
      [`m${i}`, `s${i}`, ts, cost],
    );
  });
}

const call = async (path: string, init?: RequestInit, session: WriteSession = RW) => (await handleRequest(new Request(BASE + path, init), db, PORT, undefined, session))!;
const projects = async (query = "") => (await (await call(`/api/projects${query}`)).json()) as ProjectsResponse;
const names = (r: ProjectsResponse) => r.items.map((i) => i.project);
const state = async (session?: WriteSession) => (await (await call("/api/projects/hidden", undefined, session)).json()) as HiddenListResponse;
const msg = async (res: Response) => ((await res.json()) as { error: string }).error;

async function put(body: unknown, over: { headers?: Record<string, string>; session?: WriteSession; match?: string | null } = {}) {
  const headers: Record<string, string> = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers };
  const match = over.match === undefined ? (await state()).etag : over.match;
  if (match !== null) headers["if-match"] = match;
  return call("/api/projects/hidden", { method: "PUT", headers, body: typeof body === "string" ? body : JSON.stringify(body) }, over.session);
}
const backups = () => (existsSync(join(ctx.app, "backups")) ? readdirSync(join(ctx.app, "backups")).length : 0);

beforeEach(() => {
  db = openDb();
  seed();
});
afterEach(() => db.close());

describe("GET /api/projects hidden modes", () => {
  test("default shows everything with hidden=false and hidden_count 0 while nothing is hidden", async () => {
    const r = await projects();
    expect(names(r)).toEqual(["/w/a", "/w/a/sub", "/w/ab", "/w/%x", "/w/c"]);
    expect(r.items.every((i) => i.hidden === false)).toBe(true);
    expect([r.total, r.hidden_count]).toEqual([5, 0]);
  });

  test("exclude / only / include filter rows and total; hidden_count ignores the mode", async () => {
    await put({ add: ["/w/a"] });
    const exclude = await projects();
    expect([names(exclude), exclude.total, exclude.hidden_count]).toEqual([["/w/ab", "/w/%x", "/w/c"], 3, 2]);
    const only = await projects("?hidden=only");
    expect([names(only), only.total, only.hidden_count]).toEqual([["/w/a", "/w/a/sub"], 2, 2]);
    expect(only.items.every((i) => i.hidden)).toBe(true);
    const all = await projects("?hidden=include");
    expect(all.total).toBe(5);
    expect(all.items.map((i) => i.hidden)).toEqual([true, true, false, false, false]);
    expect(all.hidden_count).toBe(2);
  });

  test("paging and total cover the filtered set", async () => {
    await put({ add: ["/w/a"] });
    const p1 = await projects("?pageSize=2");
    const p2 = await projects("?pageSize=2&page=2");
    expect([names(p1), p1.total]).toEqual([["/w/ab", "/w/%x"], 3]);
    expect([names(p2), p2.total]).toEqual([["/w/c"], 3]);
  });

  test("a prefix is a path boundary and % / _ are literal", async () => {
    await put({ add: ["/w/%x"] });
    expect(names(await projects("?hidden=only"))).toEqual(["/w/%x"]);
    await put({ add: ["/w/_b", "/w/%"], remove: ["/w/%x"] });
    const r = await projects("?hidden=only");
    expect([names(r), r.hidden_count]).toEqual([[], 0]); // /w/_b matches no row; /w/% hides /w/% and below only
  });

  test("an unknown hidden mode is 400", async () => {
    const res = await call("/api/projects?hidden=nope");
    expect([res.status, await msg(res)]).toEqual([400, 'invalid hidden "nope": use one of exclude, only, include']);
  });
});

describe("/api/projects/hidden", () => {
  test("GET returns the list and etag; works read-only", async () => {
    expect(await state({ readOnly: true, token: null })).toEqual({ hidden: [], etag: "none", invalid: [] });
    const res = await put({ add: ["/w/b/", "/w/a"] });
    const body = (await res.json()) as HiddenListResponse;
    expect(body.hidden).toEqual(["/w/a", "/w/b"]);
    expect(await state()).toEqual(body);
    expect(JSON.parse(readFileSync(configPath(), "utf8")).hiddenProjects).toEqual(["/w/a", "/w/b"]);
  });

  test("remove, and the key disappears when the list empties", async () => {
    await put({ add: ["/w/a", "/w/b"] });
    expect(((await (await put({ remove: ["/w/a"] })).json()) as HiddenListResponse).hidden).toEqual(["/w/b"]);
    await put({ remove: ["/w/b"] });
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).not.toHaveProperty("hiddenProjects");
  });

  test("hand-edited bad entries are ignored on load, listed as invalid, and 'Clean up' rewrites the file", async () => {
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({ hiddenProjects: ["/w/a", "~/old", "/", 7, "/w/a\0x"] }));
    const s = await state();
    expect([s.hidden, s.invalid]).toEqual([["/w/a"], ["~/old", "/", "7", "/w/a\0x"]]);
    expect(names(await projects())).toEqual(["/w/ab", "/w/%x", "/w/c"]); // the valid entry still hides, nothing crashes
    expect((await put({ add: ["/w/c"] })).status).toBe(200); // a later PUT used to fail on the bad entries
    expect(JSON.parse(readFileSync(configPath(), "utf8")).hiddenProjects).toEqual(["/w/a", "/w/c"]);
    expect((await state()).invalid).toEqual([]);
  });

  test("a non-array hiddenProjects is one invalid entry; Clean up with remove persists the fix even when nothing else changes", async () => {
    mkdirSync(dirname(configPath()), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({ hiddenProjects: "/w/a" }));
    const s = await state();
    expect([s.hidden, s.invalid]).toEqual([[], ["/w/a"]]);
    const res = await put({ remove: s.invalid });
    expect(res.status).toBe(200);
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).not.toHaveProperty("hiddenProjects");
    expect((await state()).invalid).toEqual([]);
  });

  test("a no-op PUT writes nothing", async () => {
    await put({ add: ["/w/a"] });
    const text = readFileSync(configPath(), "utf8");
    const count = backups();
    const res = await put({ add: ["/w/a"], remove: ["/nothing"] });
    expect(res.status).toBe(200);
    expect(readFileSync(configPath(), "utf8")).toBe(text);
    expect(backups()).toBe(count);
  });

  test("428 without If-Match, 412 on a stale etag", async () => {
    const none = await put({ add: ["/w/a"] }, { match: null });
    expect([none.status, await msg(none)]).toEqual([428, "If-Match header is required"]);
    const stale = await put({ add: ["/w/a"] }, { match: "stale" });
    expect([stale.status, await msg(stale)]).toEqual([412, "config changed outside this page; reload"]);
    expect((await state()).hidden).toEqual([]);
  });

  test("412 wins over a 400 body", async () => {
    expect((await put({ bogus: 1 }, { match: "stale" })).status).toBe(412);
  });

  test("400 for bad bodies and bad paths; nothing is written", async () => {
    const bodies: unknown[] = [[], "null", { bogus: 1 }, { add: "/a" }, { add: [5] }, { add: ["rel/path"] }, { add: ["/"] }, { add: ["/a\0b"] }, { remove: ["x"] }, { add: Array.from({ length: 501 }, (_, i) => `/p${i}`) }];
    for (const body of bodies) expect([JSON.stringify(body).slice(0, 30), (await put(body)).status]).toEqual([JSON.stringify(body).slice(0, 30), 400]);
    expect(existsSync(configPath())).toBe(false);
    expect(await msg(await put({ bogus: 1 }))).toBe('unknown field "bogus"');
  });

  test("403 read-only, and the CSRF checks; nothing written", async () => {
    expect((await put({ add: ["/w/a"] }, { session: { readOnly: true, token: null } })).status).toBe(403);
    expect((await put({ add: ["/w/a"] }, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await put({ add: ["/w/a"] }, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await put({ add: ["/w/a"] }, { headers: { "x-cm-token": "wrong" } })).status).toBe(403);
    expect((await put({ add: ["/w/a"] }, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await put("{not json")).status).toBe(400);
    const noOrigin = await call("/api/projects/hidden", { method: "PUT", headers: { "x-cm-token": TOKEN, "content-type": "application/json", "if-match": "none" }, body: "{}" });
    expect(noOrigin.status).toBe(403);
    expect(existsSync(configPath())).toBe(false);
  });

  test("foreign Host is 403, other methods are 405, and no CORS headers are sent", async () => {
    const foreign = await call("/api/projects/hidden", { headers: { host: "evil.example" } });
    expect(foreign.status).toBe(403);
    for (const method of ["POST", "PATCH", "DELETE"]) expect((await call("/api/projects/hidden", { method, headers: { origin: BASE } })).status).toBe(405);
    const ok = await put({ add: ["/w/a"] });
    for (const res of [ok, await call("/api/projects/hidden"), await call("/api/projects")]) {
      expect([...res.headers.keys()].filter((h) => h.startsWith("access-control-"))).toEqual([]);
    }
  });

  test("a broken config.json is a 500 on both reads", async () => {
    await put({ add: ["/w/a"] });
    await Bun.write(configPath(), "{ not json");
    expect((await call("/api/projects/hidden")).status).toBe(500);
    expect((await call("/api/projects")).status).toBe(500);
  });
});
