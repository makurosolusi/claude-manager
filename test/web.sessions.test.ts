import { expect, test } from "bun:test";
import { identityOf, withQuery } from "../src/web/lib/api.client.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { parseSessionsQuery, patchSessions, sessionsApi, sessionsApiPath, sessionsCountLabel, sessionsHref, type SessionsState } from "../src/web/lib/sessions.query.ts";

const parse = (qs: string) => parseSessionsQuery(new URLSearchParams(qs));
const SINCE = "2026-01-01T00:00:00.000Z";
const base = parse("");

test("empty params parse to defaults: last active, newest first, grouped by day, archived hidden", () => {
  expect(base).toMatchObject({ q: "", sort: "last", dir: "desc", page: 1, size: 50, group: "day", archived: false });
  expect(base.filters).toEqual({ project: [], family: [], role: [], status: [] });
});

test("unknown facet values and groups are dropped", () => {
  const s = parse("family=opus&family=gpt&status=live&group=agent&sort=bogus");
  expect(s.filters.family).toEqual(["opus"]);
  expect(s.filters.status).toEqual(["live"]);
  expect(s.group).toBe("day");
  expect(s.sort).toBe("last");
});

test("group=none stays explicit; archived=only switches to the archived view", () => {
  expect(parse("group=none").group).toBe("none");
  expect(parse("archived=only").archived).toBe(true);
  expect(parse("archived=include").archived).toBe(false);
  expect(parse("empty=1").archived).toBe(false); // the old client-side toggle is gone
  expect(sessionsHref(parse("group=none&archived=only"), "30d")).toBe("#/sessions?group=none&archived=only");
});

test("the archived view reaches the server as archived=only on the list, the groups and a group's rows", () => {
  const view = { ...base, archived: true };
  const get = (o: Parameters<typeof sessionsApiPath>[2]) => new URL(sessionsApiPath(SINCE, view, o), "http://x").searchParams.get("archived");
  expect([get({}), get({ groups: true }), get({ only: { by: "project", key: "/a" } })]).toEqual(["only", "only", "only"]);
  expect(new URL(sessionsApiPath(SINCE, base, {}), "http://x").searchParams.has("archived")).toBe(false); // default = exclude
});

test("switching the archived view returns to page 1 and keeps the rest", () => {
  const s = patchSessions({ ...base, page: 3, q: "x" }, { archived: true });
  expect([s.archived, s.page, s.q]).toEqual([true, 1, "x"]);
  expect(patchSessions(s, { q: "y" }).archived).toBe(true);
});

test("grouping by day forces the last-active sort; another sort switches grouping off", () => {
  expect(parse("sort=cost").sort).toBe("last"); // default group is day
  expect(parse("group=none&sort=cost").sort).toBe("cost");
  const off = patchSessions(base, { sort: "cost", dir: "desc" });
  expect([off.group, off.sort]).toEqual(["none", "cost"]);
  expect(patchSessions(base, { sort: "last", dir: "asc" })).toMatchObject({ group: "day", sort: "last", dir: "asc" });
  expect(patchSessions(off, { group: "day" })).toMatchObject({ group: "day", sort: "last" });
  expect(patchSessions({ ...base, group: "project" }, { sort: "cost" })).toMatchObject({ group: "project", sort: "cost" });
});

test("defaults and the default range are dropped from the href", () => {
  expect(sessionsHref(base, "30d")).toBe("#/sessions");
});

test("the day group is client-side: it never reaches the server", () => {
  const qs = new URL(sessionsApiPath(SINCE, base, { facets: true }), "http://x").searchParams;
  expect(qs.has("by") || qs.has("group")).toBe(false);
  expect(new URL(sessionsApiPath(SINCE, base, { facets: true }), "http://x").pathname).toBe("/api/sessions");
});

test("state and range round-trip through the href with repeated facet keys", () => {
  const state: SessionsState = { ...base, q: "api", sort: "cost", dir: "asc", page: 2, size: 25, group: "project", archived: true, filters: { ...base.filters, family: ["opus", "haiku"], project: ["/w/acme/web"] } };
  const { path, params } = parseHash(sessionsHref(state, "7d"));
  expect(path).toBe("/sessions");
  expect(params.get("range")).toBe("7d");
  expect(params.getAll("family")).toEqual(["opus", "haiku"]);
  expect(parseSessionsQuery(params)).toEqual(state);
});

test("list path carries filters, sort, paging and facets=1", () => {
  const s = { ...base, q: "x", filters: { ...base.filters, family: ["opus", "haiku"] } };
  const qs = new URL(sessionsApiPath(SINCE, s, { facets: true }), "http://x").searchParams;
  expect(qs.getAll("family")).toEqual(["opus", "haiku"]);
  expect([qs.get("q"), qs.get("sort"), qs.get("page"), qs.get("pageSize"), qs.get("facets")]).toEqual(["x", "last", "1", "50", "1"]);
});

test("groups path has by + filters but no paging or sort", () => {
  const s = { ...base, group: "family", filters: { ...base.filters, status: ["live"] } };
  const u = new URL(sessionsApiPath(SINCE, s, { groups: true }), "http://x");
  expect(u.pathname).toBe("/api/sessions/groups");
  expect(u.searchParams.get("by")).toBe("family");
  expect(u.searchParams.getAll("status")).toEqual(["live"]);
  expect(u.searchParams.has("page") || u.searchParams.has("sort")).toBe(false);
});

test("expanding a group narrows its dimension to that key, page 1, 10 rows", () => {
  const s = { ...base, page: 4, group: "project", filters: { ...base.filters, project: ["/a", "/b"], family: ["opus"] } };
  const qs = new URL(sessionsApiPath(SINCE, s, { only: { by: "project", key: "/b" }, size: 10 }), "http://x").searchParams;
  expect(qs.getAll("project")).toEqual(["/b"]);
  expect(qs.getAll("family")).toEqual(["opus"]);
  expect([qs.get("page"), qs.get("pageSize")]).toEqual(["1", "10"]);
});

test("count label hides a stale total on error", () => {
  expect(sessionsCountLabel(42, true)).toBe("—");
  expect(sessionsCountLabel(undefined, false)).toBe("Loading…");
  expect(sessionsCountLabel(1, false)).toBe("1 session");
  expect(sessionsCountLabel(1234, false)).toBe("1,234 sessions");
});

test("group subtotals carry a token-weighted cache hit", async () => {
  const { groupSpecs } = await import("../src/web/pages/sessions.groups.tsx");
  const g = { key: "/w/a", count: 2, last_ts: null, input: 10, output: 5, cache_read: 980, cache_write: 10, cost_usd: 1, unpriced: 0 };
  const [spec] = groupSpecs([g] as never, { state: { ...base, group: "project" }, since: SINCE, open: [], results: {}, toggle() {}, showAll() {} });
  expect(spec!.totals.cache).toBe("98.0%");
});

test("sessionsApi splits path and query so a range change keeps the endpoint (stale, not a skeleton)", () => {
  const a = sessionsApi(SINCE, base, { facets: true, range: "7d" });
  const b = sessionsApi(SINCE, base, { facets: true, range: "30d" });
  expect(a.path).toBe("/api/sessions");
  expect(a.path).toBe(b.path);
  expect(withQuery(a.path, a.query)).toBe(sessionsApiPath(SINCE, base, { facets: true, range: "7d" }));
  expect(identityOf(withQuery(a.path, a.query))).not.toBe(identityOf(withQuery(b.path, b.query)));
  const refreshed = sessionsApi("2026-01-02T00:00:00.000Z", base, { facets: true, range: "7d" });
  expect(identityOf(withQuery(refreshed.path, refreshed.query))).toBe(identityOf(withQuery(a.path, a.query)));
});
