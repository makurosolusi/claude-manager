import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";
import { seed } from "./items.helpers.ts";

let s: ReturnType<typeof makeServer>;
const fresh = () => (s = makeServer());
afterEach(() => s.close());

const get = async (path: string) => (await s.call("GET", path, { token: ADMIN })).json() as Promise<any>;
const post = async (path: string, body: unknown) => s.call("POST", path, { token: ADMIN, body });
const statusOf = (id: number) => (s.db.query("SELECT status FROM feedback WHERE id = ?").get(id) as { status: string } | null)?.status ?? null;

describe("auth", () => {
  test("only the admin token reaches the item routes; reader and device tokens get 403, no token 401", async () => {
    fresh();
    const reader = await s.reader("r1", ["*"]);
    const calls: [string, string, unknown?][] = [
      ["GET", "/v1/admin/items"], ["PATCH", "/v1/admin/items/1", { title: "x" }], ["POST", "/v1/admin/items/bulk", { ids: [1], action: "trash" }],
      ["POST", "/v1/admin/items/restore", { ids: [1] }], ["POST", "/v1/admin/clean", { filter: { kind: "bug" } }], ["GET", "/v1/admin/export"], ["POST", "/v1/admin/import", []],
    ];
    for (const [m, p, body] of calls) {
      expect((await s.call(m, p, { token: reader, body })).status).toBe(403);
      expect((await s.call(m, p, { token: DEV_A, body })).status).toBe(403);
      expect((await s.call(m, p, { body })).status).toBe(401);
    }
  });
});

describe("GET /v1/admin/items", () => {
  test("paginates with a cursor, default 50 and a cap of 200, with no repeats or gaps", async () => {
    fresh();
    for (let i = 0; i < 130; i++) seed(s.db, { createdAt: 5000 + (i % 7) });
    const all = await get("/v1/admin/items?limit=500");
    expect(all.items).toHaveLength(130);
    expect((await get("/v1/admin/items")).items).toHaveLength(50);
    const seen: number[] = [];
    let cursor: string | null = "";
    let pages = 0;
    while (cursor !== null) {
      const page: any = await get(`/v1/admin/items?limit=40&cursor=${cursor}`);
      seen.push(...page.items.map((i: { id: number }) => i.id));
      cursor = page.nextCursor;
      pages++;
    }
    expect(pages).toBe(4);
    expect(seen).toHaveLength(130);
    expect(new Set(seen).size).toBe(130);
    expect(seen).toEqual(all.items.map((i: { id: number }) => i.id));
  });

  test("sorts by createdAt, updatedAt and count in both directions, with the cursor following the sort", async () => {
    fresh();
    const a = seed(s.db, { createdAt: 10, updatedAt: 30, count: 5 });
    const b = seed(s.db, { createdAt: 20, updatedAt: 10, count: 1 });
    const c = seed(s.db, { createdAt: 30, updatedAt: 20, count: 3 });
    const ids = async (q: string) => (await get(`/v1/admin/items?${q}`)).items.map((i: { id: number }) => i.id);
    expect(await ids("sort=createdAt&order=asc")).toEqual([a, b, c]);
    expect(await ids("")).toEqual([c, b, a]);
    expect(await ids("sort=updatedAt&order=desc")).toEqual([a, c, b]);
    expect(await ids("sort=count&order=desc")).toEqual([a, c, b]);
    expect(await ids("sort=count&order=asc")).toEqual([b, c, a]);
    const p1 = await get("/v1/admin/items?sort=count&order=desc&limit=2");
    expect((await get(`/v1/admin/items?sort=count&order=desc&limit=2&cursor=${p1.nextCursor}`)).items.map((i: { id: number }) => i.id)).toEqual([b]);
    expect((await s.call("GET", `/v1/admin/items?sort=createdAt&cursor=${p1.nextCursor}`, { token: ADMIN })).status).toBe(400);
  });

  test("filters by status, kind, project, machine, label and searches title and body; trash is hidden unless asked for", async () => {
    fresh();
    const a = seed(s.db, { title: "Crash on start", kind: "bug", project: "p1", machine: "m1", labels: ["ui", "p1"] });
    const b = seed(s.db, { title: "Dark mode", body: "I want 100% dark_mode", kind: "idea", project: "p2", machine: "m2", status: "claimed" });
    const c = seed(s.db, { title: "Old", kind: "bug", project: "p1", status: "trashed", trashedAt: 5 });
    const ids = async (q: string) => (await get(`/v1/admin/items?${q}`)).items.map((i: { id: number }) => i.id).sort();
    expect(await ids("")).toEqual([a, b]);
    expect(await ids("status=trash")).toEqual([c]);
    expect(await ids("status=trashed")).toEqual([c]);
    expect(await ids("status=claimed")).toEqual([b]);
    expect(await ids("kind=idea")).toEqual([b]);
    expect(await ids("project=p1")).toEqual([a]);
    expect(await ids("machine=m2")).toEqual([b]);
    expect(await ids("label=ui")).toEqual([a]);
    expect(await ids("q=crash")).toEqual([a]);
    expect(await ids("q=100%25")).toEqual([b]);
    expect(await ids("q=dark_mode")).toEqual([b]);
    expect(await ids("q=%25")).toEqual([b]);
    expect(await ids("kind=bug&project=p1&label=p1")).toEqual([a]);
    for (const bad of ["status=nope", "kind=x", "project=a%20b", "sort=title", "order=up", "limit=0", "limit=abc"]) expect((await s.call("GET", `/v1/admin/items?${bad}`, { token: ADMIN })).status).toBe(400);
  });

  test("a list item has the console fields, no body and no hashes", async () => {
    fresh();
    seed(s.db, { title: "T", project: "p", labels: ["x"], count: 2 });
    const [it] = (await get("/v1/admin/items")).items;
    expect(it).toMatchObject({ title: "T", project: "p", labels: ["x"], count: 2, status: "new", trashedAt: null, claimedBy: null });
    expect(Object.keys(it)).not.toContain("body");
    expect(JSON.stringify(it)).not.toMatch(/sender|ip_?hash/i);
  });
});

describe("GET /v1/admin/items/:id", () => {
  test("answers the full item with body, 404 for an unknown or non-numeric id, and is admin only", async () => {
    fresh();
    const id = seed(s.db, { title: "T", body: "the body", clientId: "cid-1" });
    expect(await get(`/v1/admin/items/${id}`)).toMatchObject({ id, title: "T", body: "the body", clientId: "cid-1", device: "phone" });
    expect((await s.call("GET", "/v1/admin/items/9999", { token: ADMIN })).status).toBe(404);
    expect((await s.call("GET", "/v1/admin/items/abc", { token: ADMIN })).status).toBe(404);
    expect((await s.call("GET", `/v1/admin/items/${id}`, { token: await s.reader("r2", ["*"]) })).status).toBe(403);
    expect((await s.call("GET", `/v1/admin/items/${id}`)).status).toBe(401);
  });
});

describe("PATCH /v1/admin/items/:id", () => {
  test("edits title, body, kind, labels and status, validated, and answers the full item", async () => {
    fresh();
    const id = seed(s.db, { title: "old" });
    const r = await s.call("PATCH", `/v1/admin/items/${id}`, { token: ADMIN, body: { title: "  new title ", body: "new body", kind: "idea", labels: ["a", "a", "b"], status: "done", note: "n" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ id, title: "new title", body: "new body", kind: "idea", labels: ["a", "b"], status: "done", note: "n" });
    for (const body of [{}, { title: "" }, { title: "x".repeat(121) }, { status: "bogus" }, { kind: "x" }, { labels: "a" }, { labels: Array(21).fill("a") }, { body: "x".repeat(8001) }]) {
      expect((await s.call("PATCH", `/v1/admin/items/${id}`, { token: ADMIN, body })).status).toBe(400);
    }
    expect((await s.call("PATCH", "/v1/admin/items/9999", { token: ADMIN, body: { title: "x" } })).status).toBe(404);
    expect((await s.call("PATCH", "/v1/admin/items/abc", { token: ADMIN, body: { title: "x" } })).status).toBe(404);
  });

  test("trashing through PATCH remembers the old status and restoring puts it back", async () => {
    fresh();
    const id = seed(s.db, { status: "done" });
    const t = await (await s.call("PATCH", `/v1/admin/items/${id}`, { token: ADMIN, body: { status: "trash" } })).json() as any;
    expect(t).toMatchObject({ status: "trashed" });
    expect(t.trashedAt).toBeGreaterThan(0);
    expect(((await (await post("/v1/admin/items/restore", { ids: [id] })).json()) as any).restored).toBe(1);
    expect(statusOf(id)).toBe("done");
  });
});

describe("POST /v1/admin/items/bulk and /restore", () => {
  test("status, label add and remove, trash, restore and delete-forever each run once over the ids", async () => {
    fresh();
    const [a, b, c] = [seed(s.db, { labels: ["x"] }), seed(s.db, { status: "claimed" }), seed(s.db)];
    const bulk = async (body: unknown) => ((await (await post("/v1/admin/items/bulk", body)).json()) as any).affected;
    expect(await bulk({ ids: [a, b, 9999], action: "status", status: "done" })).toBe(2);
    expect([statusOf(a), statusOf(b), statusOf(c)]).toEqual(["done", "done", "new"]);
    expect(await bulk({ ids: [a, b, c], action: "label", label: "x" })).toBe(2);
    expect((s.db.query("SELECT labels FROM feedback WHERE id = ?").get(a) as { labels: string }).labels).toBe('["x"]');
    expect((s.db.query("SELECT labels FROM feedback WHERE id = ?").get(c) as { labels: string }).labels).toBe('["x"]');
    expect(await bulk({ ids: [a, c], action: "label", label: "x", remove: true })).toBe(2);
    expect((s.db.query("SELECT labels FROM feedback WHERE id = ?").get(a) as { labels: string }).labels).toBe("[]");
    expect(await bulk({ ids: [a, b], action: "trash" })).toBe(2);
    expect(await bulk({ ids: [a, b], action: "trash" })).toBe(0);
    expect((await get("/v1/admin/items")).items.map((i: { id: number }) => i.id)).toEqual([c]);
    expect(await bulk({ ids: [a], action: "restore" })).toBe(1);
    expect(statusOf(a)).toBe("done");
    expect(await bulk({ ids: [a, b, c], action: "delete-forever" })).toBe(1);
    expect([statusOf(a), statusOf(b), statusOf(c)]).toEqual(["done", null, "new"]);
  });

  test("validates ids (1 to 500 positive integers) and the action", async () => {
    fresh();
    const code = async (body: unknown) => (await post("/v1/admin/items/bulk", body)).status;
    expect(await code({ ids: [], action: "trash" })).toBe(400);
    expect(await code({ ids: Array.from({ length: 501 }, (_, i) => i + 1), action: "trash" })).toBe(400);
    expect(await code({ ids: Array.from({ length: 500 }, (_, i) => i + 1), action: "trash" })).toBe(200);
    expect(await code({ ids: [0], action: "trash" })).toBe(400);
    expect(await code({ ids: ["1"], action: "trash" })).toBe(400);
    expect(await code({ ids: [1], action: "explode" })).toBe(400);
    expect(await code({ ids: [1], action: "status", status: "x" })).toBe(400);
    expect(await code({ ids: [1], action: "label", label: "" })).toBe(400);
    expect((await post("/v1/admin/items/restore", { ids: [] })).status).toBe(400);
  });
});
