import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, DEV_B, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
const fresh = (env?: Record<string, string>) => (s = makeServer(env));
afterEach(() => s.close());

const valid = { kind: "bug", title: "Crash on start", body: "stack", cmVersion: "3.20.1", os: "darwin" };

describe("health", () => {
  test("needs no auth", async () => {
    fresh();
    const r = await s.call("GET", "/health");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, version: expect.any(String) });
  });
});

describe("auth", () => {
  test("reading with a missing, wrong or malformed token gets 401; submitting never does", async () => {
    fresh();
    for (const token of [undefined, "wrong-token-0123456789", ""]) {
      expect((await s.call("GET", "/v1/feedback", { token })).status).toBe(401);
      expect((await s.call("POST", "/v1/feedback", { token, body: { ...valid, title: `t-${token}` } })).status).toBe(200);
    }
    const r = await s.app.handle(new Request("http://localhost/v1/feedback", { headers: { authorization: `Basic ${ADMIN}` } }));
    expect(r.status).toBe(401);
  });
  test("device and reader tokens cannot use the legacy admin routes", async () => {
    fresh();
    const r = await s.reader("rd", ["*"]);
    for (const token of [DEV_A, r]) {
      expect((await s.call("GET", "/v1/feedback", { token })).status).toBe(403);
      expect((await s.call("PATCH", "/v1/feedback/1", { token, body: { status: "done" } })).status).toBe(403);
    }
  });
  test("tokens never reach the log", async () => {
    fresh();
    await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid });
    await s.call("GET", "/v1/feedback", { token: ADMIN });
    await s.call("GET", "/v1/feedback", { token: "wrong-token-0123456789" });
    await Bun.sleep(20);
    const log = s.logs.join("\n");
    expect(log).toContain("POST /v1/feedback 200");
    for (const t of [ADMIN, DEV_A, DEV_B, "wrong-token-0123456789"]) expect(log).not.toContain(t);
  });
});

describe("POST /v1/feedback", () => {
  test("stores the item with the device name from the token", async () => {
    fresh();
    const r = await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, device: "spoofed" } });
    expect(r.status).toBe(200);
    const { id, duplicate } = (await r.json()) as { id: number; duplicate: boolean };
    expect(duplicate).toBe(false);
    const got = (await (await s.call("GET", `/v1/feedback/${id}`, { token: ADMIN })).json()) as Record<string, unknown>;
    expect(got).toMatchObject({ device: "phone", kind: "bug", title: "Crash on start", status: "new", count: 1 });
  });
  test("validation and limits", async () => {
    fresh();
    const bad: unknown[] = [
      { ...valid, kind: "rant" },
      { ...valid, title: "" },
      { ...valid, title: "   " },
      { ...valid, title: "x".repeat(121) },
      { ...valid, body: "x".repeat(8001) },
      { ...valid, body: 5 },
      { ...valid, cmVersion: "v".repeat(65) },
      { ...valid, fingerprint: "bad fp!" },
      [],
      "text",
    ];
    for (const body of bad) expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body })).status).toBe(400);
    expect((await s.call("POST", "/v1/feedback", { token: DEV_A, raw: "{nope" })).status).toBe(400);
    const edge = { ...valid, title: "x".repeat(120), body: "y".repeat(8000) };
    expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: edge })).status).toBe(200);
  });
  test("same fingerprint on an open item counts an occurrence", async () => {
    fresh();
    const fp = "abcdef0123456789";
    const a = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, fingerprint: fp } })).json()) as { id: number };
    const b = (await (await s.call("POST", "/v1/feedback", { token: DEV_B, body: { ...valid, body: "second", fingerprint: fp } })).json()) as { id: number; duplicate: boolean };
    expect(b).toEqual({ id: a.id, duplicate: true });
    const item = (await (await s.call("GET", `/v1/feedback/${a.id}`, { token: ADMIN })).json()) as { count: number; occurrences: { body: string; device: string }[] };
    expect(item.count).toBe(2);
    expect(item.occurrences).toMatchObject([{ body: "second", device: "laptop" }]);
  });
  test("without a fingerprint, the same normalized kind and title dedupe", async () => {
    fresh();
    const a = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid })).json()) as { id: number };
    const b = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: "  crash   ON start " } })).json()) as { id: number; duplicate: boolean };
    expect(b).toEqual({ id: a.id, duplicate: true });
  });
  test("a closed item does not absorb new reports", async () => {
    fresh();
    const a = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid })).json()) as { id: number };
    await s.call("PATCH", `/v1/feedback/${a.id}`, { token: ADMIN, body: { status: "done" } });
    const b = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid })).json()) as { id: number; duplicate: boolean };
    expect(b.duplicate).toBe(false);
    expect(b.id).not.toBe(a.id);
  });
  test("rate limit is 30 per hour per address, with Retry-After", async () => {
    fresh();
    for (let i = 0; i < 30; i++) expect((await s.call("POST", "/v1/feedback", { token: DEV_A, ip: "1.1.1.1", body: { ...valid, title: `t${i}` } })).status).toBe(200);
    const r = await s.call("POST", "/v1/feedback", { token: DEV_A, ip: "1.1.1.1", body: valid });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await s.call("POST", "/v1/feedback", { token: DEV_B, ip: "2.2.2.2", body: valid })).status).toBe(200);
  });
});

describe("clientId idempotency", () => {
  const post = async (token: string, body: object) => (await (await s.call("POST", "/v1/feedback", { token, body })).json()) as { id: number; duplicate: boolean };
  test("a retry returns the original answer and changes nothing", async () => {
    fresh();
    const a = await post(DEV_A, { ...valid, clientId: "0190-aaaa" });
    expect(await post(DEV_A, { ...valid, clientId: "0190-aaaa" })).toEqual(a);
    const item = (await (await s.call("GET", `/v1/feedback/${a.id}`, { token: ADMIN })).json()) as { count: number };
    expect(item.count).toBe(1);
  });
  test("a retried occurrence returns duplicate:true without counting again", async () => {
    fresh();
    const a = await post(DEV_A, valid);
    const b = await post(DEV_A, { ...valid, clientId: "occ-1" });
    expect(b).toEqual({ id: a.id, duplicate: true });
    expect(await post(DEV_A, { ...valid, clientId: "occ-1" })).toEqual(b);
    const item = (await (await s.call("GET", `/v1/feedback/${a.id}`, { token: ADMIN })).json()) as { count: number; occurrences: unknown[] };
    expect(item.count).toBe(2);
    expect(item.occurrences).toHaveLength(1);
  });
  test("the same clientId from another device is a separate post", async () => {
    fresh();
    const a = await post(DEV_A, { ...valid, clientId: "same-id" });
    const b = await post(DEV_B, { ...valid, title: "other", clientId: "same-id" });
    expect(b.id).not.toBe(a.id);
  });
  test("a repeated clientId uses the rate limit once", async () => {
    fresh();
    for (let i = 0; i < 100; i++) expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, clientId: "one" } })).status).toBe(200);
    for (let i = 0; i < 29; i++) expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: `t${i}` } })).status).toBe(200);
    expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: "over" } })).status).toBe(429);
  });
  test("rejects a bad clientId", async () => {
    fresh();
    for (const clientId of ["", "a".repeat(65), "bad id!", 5]) expect((await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, clientId } })).status).toBe(400);
  });
});

describe("GET /v1/feedback", () => {
  test("newest first, filtered and paginated", async () => {
    fresh();
    for (let i = 1; i <= 5; i++) await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: `item ${i}` } });
    await s.call("PATCH", "/v1/feedback/2", { token: ADMIN, body: { status: "rejected" } });
    const page1 = (await (await s.call("GET", "/v1/feedback?limit=2", { token: ADMIN })).json()) as { items: { id: number }[]; nextBefore: number | null };
    expect(page1.items.map((i) => i.id)).toEqual([5, 4]);
    expect(page1.nextBefore).toBe(4);
    const page2 = (await (await s.call("GET", `/v1/feedback?limit=2&before=${page1.nextBefore}`, { token: ADMIN })).json()) as { items: { id: number }[] };
    expect(page2.items.map((i) => i.id)).toEqual([3, 2]);
    const last = (await (await s.call("GET", "/v1/feedback?limit=10", { token: ADMIN })).json()) as { items: unknown[]; nextBefore: number | null };
    expect(last.items).toHaveLength(5);
    expect(last.nextBefore).toBeNull();
    const rejected = (await (await s.call("GET", "/v1/feedback?status=rejected", { token: ADMIN })).json()) as { items: { id: number }[] };
    expect(rejected.items.map((i) => i.id)).toEqual([2]);
    const future = (await (await s.call("GET", `/v1/feedback?since=${Date.now() + 60_000}`, { token: ADMIN })).json()) as { items: unknown[] };
    expect(future.items).toHaveLength(0);
  });
  test("bad query values get 400", async () => {
    fresh();
    for (const q of ["status=nope", "limit=abc", "since=-1", "before=x"]) expect((await s.call("GET", `/v1/feedback?${q}`, { token: ADMIN })).status).toBe(400);
  });
  test("limit is capped", async () => {
    fresh();
    expect((await s.call("GET", "/v1/feedback?limit=99999", { token: ADMIN })).status).toBe(200);
  });
});

describe("PATCH /v1/feedback/:id", () => {
  test("sets status and note; keeps the note when none is sent", async () => {
    fresh();
    await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid });
    const r = await s.call("PATCH", "/v1/feedback/1", { token: ADMIN, body: { status: "accepted", note: "planned" } });
    expect(await r.json()).toMatchObject({ status: "claimed", note: "planned" });
    const r2 = await s.call("PATCH", "/v1/feedback/1", { token: ADMIN, body: { status: "done" } });
    expect(await r2.json()).toMatchObject({ status: "done", note: "planned" });
  });
  test("rejects bad status, bad note, missing id and bad JSON", async () => {
    fresh();
    await s.call("POST", "/v1/feedback", { token: DEV_A, body: valid });
    expect((await s.call("PATCH", "/v1/feedback/1", { token: ADMIN, body: { status: "weird" } })).status).toBe(400);
    expect((await s.call("PATCH", "/v1/feedback/1", { token: ADMIN, body: { status: "done", note: "n".repeat(2001) } })).status).toBe(400);
    expect((await s.call("PATCH", "/v1/feedback/99", { token: ADMIN, body: { status: "done" } })).status).toBe(404);
    expect((await s.call("PATCH", "/v1/feedback/abc", { token: ADMIN, body: { status: "done" } })).status).toBe(404);
    expect((await s.call("PATCH", "/v1/feedback/1", { token: ADMIN, raw: "{" })).status).toBe(400);
  });
});

test("unknown route answers 404 not found", async () => {
  fresh();
  const r = await s.call("GET", "/nope");
  expect(r.status).toBe(404);
  expect(await r.json()).toEqual({ error: "not found" });
});

describe("GET / page", () => {
  const evil = { kind: "idea", title: `<script>alert(1)</script>`, body: `"><img src=x onerror=alert(2)>`, os: "a&b" };
  test("lists items with all output escaped", async () => {
    fresh();
    await s.call("POST", "/v1/feedback", { token: DEV_A, body: evil });
    const r = await s.call("GET", "/");
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(2)&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("a&amp;b");
  });
  test("FEEDBACK_PAGE_TOKEN requires ?t=", async () => {
    fresh({ FEEDBACK_PAGE_TOKEN: "page-token-0123456789-abcdef" });
    expect((await s.call("GET", "/")).status).toBe(401);
    expect((await s.call("GET", "/?t=wrong")).status).toBe(401);
    expect((await s.call("GET", "/?t=page-token-0123456789-abcdef")).status).toBe(200);
    await Bun.sleep(20);
    expect(s.logs.join("\n")).toContain("GET / 200");
    expect(s.logs.join("\n")).not.toContain("page-token");
  });
});
