import { afterEach, describe, expect, test } from "bun:test";
import { ADMIN, DEV_A, makeServer } from "./helpers.ts";

let s: ReturnType<typeof makeServer>;
const fresh = () => (s = makeServer());
afterEach(() => s.close());

const valid = { kind: "bug", title: "Crash", body: "stack", project: "app-3f2a1c", sender: "sender-id-0123456789" };
const put = (path: string, body: unknown) => s.call("PUT", path, { token: ADMIN, body });
const row = (id: number) => s.db.query("SELECT * FROM feedback WHERE id = ?").get(id) as Record<string, unknown>;

describe("open submit", () => {
  test("needs no token; stores project and machine; hashes sender and address", async () => {
    fresh();
    const r = await s.call("POST", "/v1/feedback", { ip: "9.9.9.9", body: { ...valid, machine: "laptop-1" } });
    expect(r.status).toBe(200);
    const { id } = (await r.json()) as { id: number };
    const item = row(id);
    expect(item).toMatchObject({ project: "app-3f2a1c", machine: "laptop-1", status: "new" });
    expect(String(item.sender_hash)).toMatch(/^[0-9a-f]{32}$/);
    expect(String(item.ip_hash)).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(item)).not.toContain("9.9.9.9");
    expect(JSON.stringify(item)).not.toContain(valid.sender);
  });
  test("an old device token still works and only fills the machine; a wrong token is ignored", async () => {
    fresh();
    const a = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: "a" } })).json()) as { id: number };
    expect(row(a.id).machine).toBe("phone");
    const b = (await (await s.call("POST", "/v1/feedback", { token: DEV_A, body: { ...valid, title: "b", machine: "mine" } })).json()) as { id: number };
    expect(row(b.id).machine).toBe("mine");
    expect((await s.call("POST", "/v1/feedback", { token: "nonsense-token-0123456789", body: { ...valid, title: "c" } })).status).toBe(200);
  });
  test("the same report in another project is a separate item", async () => {
    fresh();
    const a = (await (await s.call("POST", "/v1/feedback", { body: valid })).json()) as { id: number };
    const b = (await (await s.call("POST", "/v1/feedback", { body: { ...valid, project: "other-aaaaaa" } })).json()) as { id: number; duplicate: boolean };
    const c = (await (await s.call("POST", "/v1/feedback", { body: valid })).json()) as { id: number; duplicate: boolean };
    expect(b.id).not.toBe(a.id);
    expect(c).toEqual({ id: a.id, duplicate: true });
  });
  test("rejects a bad project, a bad sender and an oversized body", async () => {
    fresh();
    for (const extra of [{ project: "a b" }, { project: "x".repeat(81) }, { sender: "short" }]) expect((await s.call("POST", "/v1/feedback", { body: { ...valid, ...extra } })).status).toBe(400);
    expect((await s.call("POST", "/v1/feedback", { raw: JSON.stringify({ ...valid, body: "x".repeat(70_000) }) })).status).toBe(413);
  });
});

describe("intake controls", () => {
  test("pause answers 503 with Retry-After and a message; per project; open clears it", async () => {
    fresh();
    expect((await put("/v1/admin/intake", { state: "paused", projects: ["app-3f2a1c"], message: "back soon" })).status).toBe(200);
    const r = await s.call("POST", "/v1/feedback", { body: valid });
    expect(r.status).toBe(503);
    expect(Number(r.headers.get("retry-after"))).toBe(3600);
    expect(await r.json()).toMatchObject({ code: "paused", error: "back soon" });
    expect((await s.call("POST", "/v1/feedback", { body: { ...valid, project: "other-aaaaaa" } })).status).toBe(200);
    await put("/v1/admin/intake", { state: "open" });
    expect((await s.call("POST", "/v1/feedback", { body: valid })).status).toBe(200);
  });
  test("stop refuses submits and reader routes; health and admin keep working", async () => {
    fresh();
    const rd = await s.reader("rd", ["*"]);
    await put("/v1/admin/intake", { state: "stopped" });
    const r = await s.call("POST", "/v1/feedback", { body: valid });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "stopped" });
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect((await s.call("GET", "/v1/inbox", { token: rd })).status).toBe(503);
    expect((await s.call("GET", "/health")).status).toBe(200);
    expect((await s.call("GET", "/v1/admin/intake", { token: ADMIN })).status).toBe(200);
  });
  test("a blocked sender gets a success answer, nothing is stored and the hit is counted", async () => {
    fresh();
    const first = (await (await s.call("POST", "/v1/feedback", { body: valid })).json()) as { id: number };
    expect((await s.call("POST", "/v1/admin/blocks", { token: ADMIN, body: { kind: "sender", raw: valid.sender } })).status).toBe(200);
    const r = await s.call("POST", "/v1/feedback", { body: { ...valid, title: "spam" } });
    expect(r.status).toBe(200);
    // Indistinguishable from an accept: same keys, a plausible id that leads nowhere.
    const dropped = (await r.json()) as { id: number; duplicate: boolean };
    expect(Object.keys(dropped).sort()).toEqual(Object.keys(first).sort());
    expect(dropped).toEqual({ id: first.id + 1, duplicate: false });
    expect(s.db.query("SELECT 1 FROM feedback WHERE id = ?").get(dropped.id)).toBeNull();
    expect((s.db.query("SELECT COUNT(*) AS n FROM feedback").get() as { n: number }).n).toBe(first.id);
    const blocks = (await (await s.call("GET", "/v1/admin/blocks", { token: ADMIN })).json()) as { blocks: { hits: number }[] };
    expect(blocks.blocks[0]!.hits).toBe(1);
    expect((await s.call("DELETE", "/v1/admin/blocks", { token: ADMIN, body: { kind: "sender", raw: valid.sender } })).status).toBe(200);
    expect((await s.call("POST", "/v1/feedback", { body: { ...valid, title: "fine" } })).status).toBe(200);
  });
  test("an address block and a project block drop silently too", async () => {
    fresh();
    await s.call("POST", "/v1/admin/blocks", { token: ADMIN, body: { kind: "ip", raw: "6.6.6.6" } });
    await s.call("POST", "/v1/admin/blocks", { token: ADMIN, body: { kind: "project", value: "bad-project" } });
    expect(await (await s.call("POST", "/v1/feedback", { ip: "6.6.6.6", body: valid })).json()).toEqual({ id: 1, duplicate: false });
    expect(await (await s.call("POST", "/v1/feedback", { body: { ...valid, project: "bad-project" } })).json()).toEqual({ id: 1, duplicate: false });
    expect((s.db.query("SELECT COUNT(*) AS n FROM feedback").get() as { n: number }).n).toBe(0);
  });
  test("the daily cap answers 503 full with Retry-After", async () => {
    fresh();
    const now = Date.now();
    const ins = s.db.query("INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,created_at,updated_at) VALUES ('bug','t','','','','d','fp-xxxxxxxx',?,?)");
    s.db.transaction(() => { for (let i = 0; i < 1000; i++) ins.run(now, now); })();
    const r = await s.call("POST", "/v1/feedback", { body: valid });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "full" });
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
